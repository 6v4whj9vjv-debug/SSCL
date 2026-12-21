import { call, onEvent } from '../api.js';
import { $, icon, esc, fmtBytes, fmtDate, toast, confirmDialog, openModal } from '../ui.js';
import { launchWithAnimation } from '../launchfx.js';

const LOADER_LABEL = { neoforge: 'NeoForge', forge: 'Forge', fabric: 'Fabric', quilt: 'Quilt' };

function openLoaderDialog({ versions, onDone }) {
  const mcCandidates = [];
  for (const v of versions) {
    const mc = v.mcVersion || (/^\d+\.\d+(\.\d+)?$/.test(v.id) ? v.id : '');
    if (mc && !mcCandidates.includes(mc)) mcCandidates.push(mc);
  }
  mcCandidates.sort((a, b) => (a < b ? 1 : -1));
  let busy = false;

  const { el, close } = openModal({
    title: '安装游戏加载器',
    wide: true,
    body: `<div class="col" style="gap:12px">
      <div class="row" style="gap:10px;flex-wrap:wrap">
        <label class="col" style="gap:5px;flex:1 1 130px"><span class="text-xs muted">加载器</span>
          <select class="input" id="lmLoader">
            <option value="neoforge">NeoForge</option>
            <option value="forge">Forge</option>
            <option value="fabric">Fabric</option>
            <option value="quilt">Quilt</option>
          </select>
        </label>
        <label class="col" style="gap:5px;flex:1 1 130px"><span class="text-xs muted">Minecraft 版本</span>
          <input class="input" id="lmMc" list="lmMcList" value="${esc(mcCandidates[0] || '1.21.1')}" placeholder="例如 1.21.1">
          <datalist id="lmMcList">${mcCandidates.map((mc) => `<option value="${esc(mc)}"></option>`).join('')}</datalist>
        </label>
        <label class="col" style="gap:5px;flex:1 1 150px"><span class="text-xs muted">加载器版本</span>
          <select class="input" id="lmVer"><option value="">正在获取…</option></select>
        </label>
      </div>
      <p class="text-xs muted" style="line-height:1.8;margin:0">
        加载器会自动补齐原版依赖并写入 launcher_profiles.json，安装完成后直接出现在版本列表里，<b>不需要手动改 JSON 或复制 jar</b>。
      </p>
      <div class="console" id="lmLog" style="height:150px"></div>
    </div>`,
    footer: `<button class="btn ghost" data-close>关闭</button>
      <button class="btn" id="lmImport">${icon('upload')}导入本地安装器包</button>
      <button class="btn primary" id="lmStart">${icon('download')}开始安装</button>`,
  });

  const logBox = el.querySelector('#lmLog');
  const appendLog = (text) => {
    const line = document.createElement('div');
    line.textContent = text;
    logBox.appendChild(line);
    while (logBox.childElementCount > 200) logBox.removeChild(logBox.firstChild);
    logBox.scrollTop = logBox.scrollHeight;
  };

  const off = onEvent((event) => {
    if (!event) return;
    if (event.type === 'loader-log') appendLog(event.line);
    if (event.type === 'loader-progress' && event.total) {
      appendLog(`安装器下载 ${Math.round((event.received / event.total) * 100)}%`);
    }
  });

  const loaderSel = el.querySelector('#lmLoader');
  const mcInput = el.querySelector('#lmMc');
  const verSel = el.querySelector('#lmVer');

  async function loadVersions() {
    const loader = loaderSel.value;
    const mc = mcInput.value.trim();
    verSel.innerHTML = '<option value="">正在获取…</option>';
    try {
      const list = await call('loaders:versions', { loader, mcVersion: mc });
      if (!list.length) {
        verSel.innerHTML = '<option value="">该版本没有可用加载器</option>';
        return;
      }
      verSel.innerHTML = list
        .slice(0, 40)
        .map((item, index) => `<option value="${esc(item.version)}">${esc(item.version)}${index === 0 ? '（最新）' : ''}</option>`)
        .join('');
    } catch (err) {
      verSel.innerHTML = `<option value="">获取失败：${esc(err.message)}</option>`;
    }
  }

  loaderSel.addEventListener('change', loadVersions);
  mcInput.addEventListener('change', loadVersions);

  el.querySelector('#lmStart').addEventListener('click', async (event) => {
    if (busy) return;
    const loader = loaderSel.value;
    const mcVersion = mcInput.value.trim();
    if (!mcVersion) return toast('请先填写 Minecraft 版本', 'err');
    busy = true;
    const btn = event.currentTarget;
    btn.disabled = true;
    btn.textContent = '安装中…';
    appendLog(`开始安装 ${LOADER_LABEL[loader]} ${verSel.value || '(最新)'} 到 ${mcVersion}…`);
    try {
      const result = await call('loaders:install', { loader, mcVersion, loaderVersion: verSel.value || '' });
      appendLog(`安装完成：${result.id}`);
      toast(`加载器已安装：${result.id}`, 'ok', 3600);
      if (onDone) onDone();
    } catch (err) {
      appendLog(`安装失败：${err.message}`);
      toast(`安装失败：${err.message}`, 'err', 5200);
    } finally {
      busy = false;
      btn.disabled = false;
      btn.textContent = '开始安装';
    }
  });

  el.querySelector('#lmImport').addEventListener('click', async (event) => {
    if (busy) return;
    busy = true;
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      appendLog('请选择 Forge / NeoForge 安装器 jar…');
      const result = await call('loaders:import-installer');
      if (result.canceled) {
        appendLog('已取消');
      } else {
        appendLog(`安装完成：${result.id}（${result.mcVersion}）`);
        toast(`加载器已安装：${result.id}`, 'ok', 3600);
        if (onDone) onDone();
      }
    } catch (err) {
      appendLog(`导入失败：${err.message}`);
      toast(`导入失败：${err.message}`, 'err', 5200);
    } finally {
      busy = false;
      btn.disabled = false;
    }
  });

  const originalClose = close;
  el.querySelector('[data-close]').addEventListener('click', () => {
    off();
    originalClose();
  });
  loadVersions();
}

export async function mount(container, ctx) {
  let versions = [];
  let keyword = '';
  let dirs = null;
  let settings = await call('settings:get');

  async function load() {
    [versions, dirs, settings] = await Promise.all([
      call('versions:list'),
      call('game:dirs').catch(() => null),
      call('settings:get'),
    ]);
    render();
  }

  async function openDirDialog() {
    const { openGameDirDialog } = await import('../dirdialog.js');
    openGameDirDialog({ onChanged: () => load() });
  }

  function render() {
    const filtered = versions.filter((v) => !keyword || v.id.toLowerCase().includes(keyword.toLowerCase()));
    const current = settings.lastVersionId;
    const currentDir = (dirs && dirs.current) || { path: settings.gameDir, count: versions.length };
    const previous = dirs && dirs.previous;
    const others = (dirs && dirs.others) || [];
    container.innerHTML = `
      <div class="page-head">
        <div class="head-row">
          <div class="grow">
            <h1>游戏版本</h1>
            <p class="page-sub">这个目录里有 ${versions.length} 个版本实例</p>
          </div>
          <div class="row" style="gap:8px;padding-top:6px">
            <button class="btn primary" id="vLoader">${icon('package')}安装加载器</button>
            <button class="btn" id="vDownload">${icon('download')}从镜像下载</button>
            <button class="btn" id="vImport">${icon('upload')}导入版本</button>
            <button class="btn ghost" id="vLogs" title="打开启动日志目录">${icon('folderOpen')}</button>
            <button class="btn ghost" id="vRefresh">${icon('refresh')}</button>
          </div>
        </div>
      </div>

      <div class="dir-bar">
        <span class="dir-icon">${icon('folderOpen')}</span>
        <div class="dir-main">
          <div class="dir-label">当前游戏目录</div>
          <div class="dir-path mono selectable">${esc(currentDir.path || '')}</div>
        </div>
        <div class="dir-count">${currentDir.count} 个版本</div>
        <button class="btn sm" id="vDirSwitch">切换目录</button>
        ${previous ? `<button class="btn sm ghost" id="vDirRestore" title="回到 ${esc(previous.path)}">恢复上一次</button>` : ''}
      </div>

      ${
        others.length
          ? `<div class="hint-bar">
              <div class="hint-text">
                <b>别的目录里还有整合包：${esc(others[0].path)}（${others[0].count} 个版本）</b>
                <div class="text-xs muted">刚装的实例如果搜不到，多半是装在了另一个目录。切换只改读取位置，不会动文件。</div>
              </div>
              <button class="btn sm primary" id="vSwitchDir">切过去看看</button>
            </div>`
          : ''
      }

      <div class="toolbar">
        <div class="search-box">
          ${icon('search')}
          <input class="input" id="vSearch" placeholder="搜索版本名称" value="${esc(keyword)}">
        </div>
        <span class="text-xs muted">共 ${filtered.length} 个</span>
      </div>

      <div class="list">
        ${
          filtered.length
            ? filtered
                .map(
                  (v) => `<div class="list-row ${v.corrupted ? 'is-broken' : ''}">
                    <div class="badge">${
                      v.corrupted
                        ? icon('alert')
                        : esc(v.loader.key === 'vanilla' ? (String(v.id).match(/\d+\.\d+/) || ['MC'])[0] : v.loader.label.slice(0, 2))
                    }</div>
                    <div class="info">
                      <div class="title">${esc(v.id)}
                        ${v.corrupted ? '' : `<span class="tag">${esc(v.loader.label)}</span>`}
                        ${v.id === current && !v.corrupted ? '<span class="tag" style="color:#f4c39c;border-color:rgba(240,162,89,.3);background:rgba(240,162,89,.12)">默认</span>' : ''}
                        ${
                          v.corrupted
                            ? '<span class="tag tag-broken">损坏 · 缺版本 json</span>'
                            : v.isolated
                              ? `<span class="tag tag-click" data-isolate="${esc(v.id)}" title="这个版本有自己的 mods 和存档，和其他版本互不影响。点一下改成共用">独立模组（只给这个版本用）</span>`
                              : `<span class="tag tag-click" data-isolate="${esc(v.id)}" title="模组和存档放在游戏根目录，所有版本共用。点一下改成独立">共用模组（和所有版本共用）</span>`
                        }
                        ${v.running ? '<span class="tag tag-run">运行中</span>' : ''}
                        ${v.external ? `<span class="tag tag-run" title="这个进程不是当前启动器启动的">后台运行中 · PID ${esc(v.external.pid)}</span>` : ''}
                        ${!v.corrupted && v.missingCount ? `<span class="tag" style="color:#f0c37c;border-color:rgba(240,195,124,.3);background:rgba(240,195,124,.12)">缺 ${v.missingCount} 个依赖</span>` : ''}
                      </div>
                      <div class="sub">
                        ${
                          v.corrupted
                            ? `<span>${esc(v.error || '版本 JSON 无法解析')}</span><span>${fmtDate(v.releaseTime)}</span><span>删掉这个文件夹不会影响其它版本</span>`
                            : `<span>Java ${esc(v.javaVersion)}</span>
                        ${v.mcVersion && v.mcVersion !== v.id ? `<span>MC ${esc(v.mcVersion)}</span>` : ''}
                        <span>${v.modCount || 0} 个模组</span>
                        <span>${esc(v.type)}</span>
                        <span>${fmtDate(v.releaseTime)}</span>
                        <span>${v.size ? fmtBytes(v.size) : v.inheritsFrom ? `继承 ${esc(v.inheritsFrom)}` : '未找到客户端 jar'}</span>`
                        }
                      </div>
                    </div>
                    <div class="actions">
                      ${
                        v.corrupted
                          ? `<button class="btn sm" data-folder="${esc(v.id)}">${icon('folderOpen')}打开文件夹</button>
                             <span class="actions-gap"></span>
                             <button class="btn sm danger-ghost" data-del="${esc(v.id)}" title="删除这个版本文件夹">${icon('trash')}删除</button>`
                          : `${
                              v.running
                                ? `<button class="btn sm danger" data-stop="${esc(v.id)}">${icon('stop')}停止游戏</button>`
                                : v.external
                                  ? `<button class="btn sm danger" data-kill="${esc(v.external.pid)}">${icon('stop')}结束进程</button>`
                                  : `<button class="btn sm primary" data-launch="${esc(v.id)}">${icon('play')}启动</button>`
                            }
                        <button class="btn sm" data-default="${esc(v.id)}">设为默认</button>
                        ${v.missingCount ? `<button class="btn sm" data-repair="${esc(v.id)}" title="只补下缺失的依赖文件">补全依赖</button>` : ''}
                        <span class="actions-gap"></span>
                        <button class="btn sm ghost" data-detail="${esc(v.id)}" title="版本详情">${icon('info')}</button>
                        <button class="btn sm ghost" data-folder="${esc(v.id)}" title="打开版本文件夹">${icon('folderOpen')}</button>
                        <button class="btn sm ghost" data-del="${esc(v.id)}" title="删除版本">${icon('trash')}</button>`
                      }
                    </div>
                  </div>`,
                )
                .join('')
            : `<div class="empty">${icon('package')}<div>这个游戏目录里没有版本：${esc(currentDir.path || '')}</div>
                 <div class="row" style="gap:8px;justify-content:center;margin-top:10px">
                   ${others.length ? `<button class="btn sm primary" id="vSwitchDirEmpty">切到有 ${others[0].count} 个版本的目录</button>` : ''}
                   <button class="btn sm" id="vPickDir">手动选择游戏目录</button>
                 </div></div>`
        }
      </div>`;

    $('#vLoader', container).addEventListener('click', () => {
      openLoaderDialog({ versions, onDone: load });
    });
    $('#vLogs', container).addEventListener('click', () => {
      call('logs:open').catch((err) => toast(err.message, 'err'));
    });
    $('#vDownload', container).addEventListener('click', async () => {
      const mod = await import('./downloads.js');
      mod.openDownloadCenter({ onInstalled: load });
    });
    $('#vImport', container).addEventListener('click', async () => {
      try {
        const res = await call('versions:import');
        if (res.canceled) return;
        toast(`已导入 ${res.imported.length} 个版本`, 'ok');
        load();
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    $('#vRefresh', container).addEventListener('click', load);
    ['#vDirSwitch', '#vSwitchDir', '#vSwitchDirEmpty', '#vPickDir'].forEach((sel) => {
      const btn = $(sel, container);
      if (btn) btn.addEventListener('click', openDirDialog);
    });
    const restoreBtn = $('#vDirRestore', container);
    if (restoreBtn && previous) {
      restoreBtn.addEventListener('click', async () => {
        restoreBtn.disabled = true;
        try {
          const res = await call('game:restore-dir');
          toast(`已恢复到 ${res.after.path}（${res.after.count} 个版本）`, 'ok', 4200);
          await load();
        } catch (err) {
          restoreBtn.disabled = false;
          toast(`恢复失败：${err.message}`, 'err', 4800);
        }
      });
    }
    $('#vSearch', container).addEventListener('input', (e) => {
      keyword = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const input = $('#vSearch', container);
      input.focus();
      input.setSelectionRange(pos, pos);
    });

    container.querySelectorAll('[data-launch]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const version = versions.find((v) => v.id === btn.dataset.launch);
        if (!version) return;
        const res = await launchWithAnimation(version, { accountName: settings.account.name });
        if (res.ok) {
          settings = await call('settings:patch', { lastVersionId: version.id });
          await load();
        }
      });
    });
    container.querySelectorAll('[data-stop]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const stopped = await call('versions:stop', { id: btn.dataset.stop });
        toast(stopped ? `已结束 ${btn.dataset.stop} 的进程` : '这个版本已经不在运行了', stopped ? 'ok' : 'info');
        await load();
      });
    });
    // 上次强退留下的游戏进程：不结束掉就会双开、存档被锁
    container.querySelectorAll('[data-kill]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const yes = await confirmDialog({
          title: '结束后台游戏进程',
          message:
            '这个游戏不是当前启动器启动的（多半是上次强退留下的）。结束后等 5–10 秒再点启动，存档不会坏；如果还能打开那个游戏窗口，直接关窗口更稳妥。',
          confirmText: '结束进程',
          danger: true,
        });
        if (!yes) return;
        const res = await call('processes:kill', { pid: Number(btn.dataset.kill) }).catch(() => null);
        toast(res && res.killed ? '已结束后台游戏进程' : '进程可能已经退出', res && res.killed ? 'ok' : 'info');
        await load();
      });
    });
    // 点"共用模组（和所有版本共用）"这行小字，就能改成独立模组（或改回去）
    container.querySelectorAll('[data-isolate]').forEach((tag) => {
      tag.addEventListener('click', async () => {
        const id = tag.dataset.isolate;
        const version = versions.find((v) => v.id === id);
        if (!version) return;
        const toIsolated = !version.isolated;
        tag.style.opacity = '0.5';
        try {
          const res = await call('versions:isolate', { id, isolated: toIsolated });
          toast(
            toIsolated
              ? `${id} 已改为独立模组：已复制 ${res.copied} 个模组到 versions/${id}/mods（共 ${res.modCount} 个）`
              : `${id} 已改回共用游戏根目录的 mods（原来的模组仍留在版本目录里，不会删除）`,
            'ok',
            4600,
          );
          await load();
        } catch (err) {
          toast(`切换失败：${err.message}`, 'err', 4600);
        } finally {
          tag.style.opacity = '';
        }
      });
    });
    container.querySelectorAll('[data-default]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        settings = await call('settings:patch', { lastVersionId: btn.dataset.default });
        toast(`已设为默认启动版本：${btn.dataset.default}`, 'ok');
        render();
      });
    });
    container.querySelectorAll('[data-repair]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.repair;
        btn.disabled = true;
        btn.textContent = '补全中…';
        try {
          const res = await call('versions:repair', { id });
          if (res.failed) toast(`补全完成，仍有 ${res.failed} 个文件失败，可再点一次`, 'warn', 4200);
          else toast(`依赖已补全（下载 ${res.done} 个文件，跳过已存在 ${res.skipped} 个）`, 'ok', 3600);
          await load();
        } catch (err) {
          toast(`补全失败：${err.message}`, 'err', 4800);
          btn.disabled = false;
          btn.textContent = '补全依赖';
        }
      });
    });
    container.querySelectorAll('[data-folder]').forEach((btn) => {
      btn.addEventListener('click', () => call('versions:reveal', { id: btn.dataset.folder }));
    });
    container.querySelectorAll('[data-detail]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.detail;
        try {
          const detail = await call('versions:detail', { id });
          const json = detail.json || {};
          const entry = versions.find((v) => v.id === id) || {};
          const missing = entry.missing || [];
          const rows = [
            ['版本类型', json.type || '-'],
            ['主类', json.mainClass || '-'],
            ['Java 版本', `需要 Java ${detail.javaRequired || (json.javaVersion && json.javaVersion.majorVersion) || '-'}`],
            ['资源索引', json.assets || '-'],
            ['版本目录', detail.dir],
            ['加载器', (detail.info && detail.info.loader && detail.info.loader.label) || '-'],
            [
              '模组归属',
              detail.isolated
                ? `独立模组（只给这个版本用，${entry.modCount || 0} 个模组）`
                : `共用模组（所有版本一起用，${entry.modCount || 0} 个模组）`,
            ],
            ['模组目录', detail.modsDir],
            ['缺失依赖', missing.length ? `${missing.length} 个` : '无'],
            ...(missing.length ? [['缺失文件', missing.slice(0, 6).join('、') + (missing.length > 6 ? ' …' : '')]] : []),
            ['启动日志', 'logs 目录内的 sscl-<版本>-*.log（启动器里的「查看日志」可直接打开）'],
          ];
          openModal({
            title: `版本详情 · ${id}`,
            body: `<div class="col" style="gap:2px">${rows
              .map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><span class="selectable">${esc(v)}</span></div>`)
              .join('')}</div>`,
            footer: `<button class="btn ghost" data-close>关闭</button>
              <button class="btn" id="vDetailIsolate">${detail.isolated ? '改成共用模组' : '改成独立模组'}</button>
              ${missing.length ? `<button class="btn primary" id="vDetailRepair">补全缺失依赖</button>` : ''}
              <button class="btn" id="vDetailLogs">${icon('info')}打开日志目录</button>
              <button class="btn" id="vDetailMods">${icon('folderOpen')}打开模组目录</button>
              <button class="btn" id="vDetailDir">${icon('folderOpen')}打开目录</button>`,
            onMount(el, close) {
              el.querySelector('#vDetailDir').addEventListener('click', () => call('app:open-path', { target: detail.dir }));
              el.querySelector('#vDetailMods').addEventListener('click', () =>
                call('content:open-dir', { kind: 'mods', versionId: id }).catch((err) => toast(err.message, 'err')),
              );
              el.querySelector('#vDetailLogs').addEventListener('click', () => call('logs:open'));
              el.querySelector('#vDetailIsolate').addEventListener('click', async (event) => {
                const btn = event.currentTarget;
                btn.disabled = true;
                try {
                  const res = await call('versions:isolate', { id, isolated: !detail.isolated });
                  toast(
                    res.isolated
                      ? `已改为独立模组（复制了 ${res.copied} 个模组，现在共 ${res.modCount} 个）`
                      : '已改回共用游戏根目录的 mods',
                    'ok',
                    4200,
                  );
                  close();
                  await load();
                } catch (err) {
                  toast(`切换失败：${err.message}`, 'err', 4600);
                  btn.disabled = false;
                }
              });
              const repairBtn = el.querySelector('#vDetailRepair');
              if (repairBtn) {
                repairBtn.addEventListener('click', async () => {
                  repairBtn.disabled = true;
                  repairBtn.textContent = '补全中…';
                  try {
                    const res = await call('versions:repair', { id });
                    toast(res.failed ? `仍有 ${res.failed} 个文件失败` : '依赖已补全', res.failed ? 'warn' : 'ok', 3600);
                    close();
                    load();
                  } catch (err) {
                    toast(`补全失败：${err.message}`, 'err', 4800);
                    repairBtn.disabled = false;
                    repairBtn.textContent = '补全缺失依赖';
                  }
                });
              }
            },
          });
        } catch (err) {
          toast(err.message, 'err');
        }
      });
    });
    container.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.del;
        const yes = await confirmDialog({
          title: '删除版本',
          message: `确定要删除版本「${id}」吗？版本文件夹会被移除，此操作不可恢复。`,
          confirmText: '删除',
          danger: true,
        });
        if (!yes) return;
        await call('versions:delete', { id });
        toast('版本已删除', 'ok');
        load();
      });
    });
  }

  await load();
  return {
    onEvent(event) {
      if (!event) return;
      // 游戏起起来 / 退出后刷新一次，版本列表上的"运行中"和按钮才跟着变
      if (event.type === 'launch-started' || event.type === 'launch-exit') load();
    },
  };
}
