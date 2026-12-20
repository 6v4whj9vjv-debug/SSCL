import { call, onEvent } from '../api.js';
import { icon, esc, toast, openModal, fmtDate, fmtBytes } from '../ui.js';

let offGlobal = null;

export async function openDownloadCenter({ onInstalled } = {}) {
  let versions = [];
  let loading = true;
  let error = '';
  let keyword = '';
  let activeId = '';
  let failures = [];
  let cfg = { source: 'auto', concurrency: 16 };

  try {
    cfg = await call('download:config');
  } catch (_) {
    /* 使用默认值 */
  }

  const { el, close } = openModal({
    title: '下载中心',
    wide: true,
    body: `<div class="empty">${icon('refresh')}<div>正在获取版本清单…</div></div>`,
    footer: `<button class="btn ghost" data-close>关闭</button>`,
  });

  function render() {
    const body = el.querySelector('.modal-body');
    if (loading) {
      body.innerHTML = `<div class="empty">${icon('refresh')}<div>正在从镜像获取版本清单…</div></div>`;
      return;
    }
    if (error) {
      body.innerHTML = `<div class="empty">${icon('alert')}<div>获取版本清单失败：${esc(error)}</div><button class="btn sm" data-retry>重试</button></div>`;
      const retry = body.querySelector('[data-retry]');
      if (retry) retry.addEventListener('click', load);
      return;
    }
    const list = versions.filter((v) => !keyword || v.id.toLowerCase().includes(keyword.toLowerCase()));
    body.innerHTML = `
      <div class="row" style="gap:10px;margin-bottom:10px;flex-wrap:wrap;align-items:flex-end">
        <label class="col" style="gap:4px"><span class="text-xs muted">下载源</span>
          <select class="input" id="dlSource" style="width:150px">
            <option value="auto" ${cfg.source === 'auto' ? 'selected' : ''}>自动择优（官方优先，失败自动切镜像）</option>
            <option value="official" ${cfg.source === 'official' ? 'selected' : ''}>官方直连</option>
            <option value="mirror" ${cfg.source === 'mirror' ? 'selected' : ''}>国内镜像</option>
          </select>
        </label>
        <label class="col" style="gap:4px"><span class="text-xs muted">并发数</span>
          <input class="input" id="dlConcurrency" type="number" min="1" max="32" value="${cfg.concurrency}" style="width:88px">
        </label>
        <span class="text-xs muted grow" style="padding-bottom:8px">16MB 以上的大文件会自动开多路分片下载；官方源慢了或被限速，会自动切到镜像并记住。</span>
      </div>
      <div class="row" style="gap:10px;margin-bottom:12px">
        <div class="search-box" style="flex:1"><span style="position:absolute;left:10px;top:50%;transform:translateY(-50%);color:var(--text-mute)">${icon('search')}</span>
          <input class="input" id="dlSearch" placeholder="搜索版本，例如 1.21 / 1.20.1" value="${esc(keyword)}">
        </div>
        <span class="text-xs muted nowrap">共 ${list.length} 个版本</span>
      </div>
      <div class="dl-list">
        ${list
          .map(
            (v) => `<div class="dl-row">
              <span class="id">${esc(v.id)}</span>
              <span class="type">${v.type === 'release' ? '正式版' : '快照'}</span>
              <span class="date">${fmtDate(v.releaseTime)}</span>
              <button class="btn sm primary" data-install="${esc(v.id)}">下载</button>
            </div>`,
          )
          .join('') || `<div class="empty">${icon('search')}<div>没有匹配的版本</div></div>`}
      </div>
      <div class="panel mt-20" id="dlProgressPanel" style="display:none">
        <div class="panel-head"><h3 id="dlProgressTitle">下载中</h3><div class="grow"></div><span class="pill warn" id="dlProgressPill">0%</span></div>
        <div class="pad" style="display:flex;flex-direction:column;gap:10px">
          <div class="progress"><i id="dlBar"></i></div>
          <div class="text-xs muted" id="dlMeta">等待开始…</div>
          <div class="console" id="dlLog" style="height:120px"></div>
          <div id="dlFailures"></div>
        </div>
      </div>`;

    body.querySelector('#dlSearch').addEventListener('input', (e) => {
      keyword = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const input = el.querySelector('#dlSearch');
      input.focus();
      input.setSelectionRange(pos, pos);
    });
    body.querySelector('#dlSource').addEventListener('change', async (e) => {
      cfg = await saveConfig({ source: e.target.value });
      toast(`下载源已切换为：${e.target.selectedOptions[0].textContent}`, 'ok', 2200);
    });
    body.querySelector('#dlConcurrency').addEventListener('change', async (e) => {
      cfg = await saveConfig({ concurrency: Number(e.target.value) || 16 });
      e.target.value = cfg.concurrency;
      toast(`并发数已设为 ${cfg.concurrency}`, 'ok', 2000);
    });
    body.querySelectorAll('[data-install]').forEach((btn) => {
      btn.addEventListener('click', () => install(btn.dataset.install));
    });
    renderFailures();
  }

  async function saveConfig(patch) {
    try {
      return await call('download:config-save', patch);
    } catch (err) {
      toast(err.message, 'err');
      return cfg;
    }
  }

  function renderFailures() {
    const box = el.querySelector('#dlFailures');
    if (!box) return;
    if (!failures.length || !activeId) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = `
      <div class="col" style="gap:6px">
        <div class="row" style="gap:8px;align-items:center">
          <span class="pill err">${failures.length} 个文件失败</span>
          <div class="grow"></div>
          <button class="btn sm" id="dlRetry">重试失败项</button>
        </div>
        <div class="col" style="gap:2px;max-height:110px;overflow:auto">
          ${failures
            .slice(0, 20)
            .map((f) => `<div class="text-xs muted nowrap" title="${esc(f.error)}">${esc(f.dest.split(/[\\/]/).pop())} · ${esc(f.error)}</div>`)
            .join('')}
        </div>
      </div>`;
    const btn = box.querySelector('#dlRetry');
    if (btn) btn.addEventListener('click', retry);
  }

  async function retry() {
    if (!activeId) return;
    const id = activeId;
    const btn = el.querySelector('#dlRetry');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '重试中…';
    }
    try {
      const res = await call('download:retry', { id });
      failures = res.failures || [];
      const pill = el.querySelector('#dlProgressPill');
      if (pill) {
        pill.className = failures.length ? 'pill err' : 'pill on';
        pill.textContent = failures.length ? `${failures.length} 失败` : '全部完成';
      }
      toast(failures.length ? `还有 ${failures.length} 个文件失败` : '失败文件已补齐', failures.length ? 'warn' : 'ok', 3600);
      renderFailures();
    } catch (err) {
      toast(`重试失败：${err.message}`, 'err', 4200);
    }
  }

  async function install(id) {
    if (activeId) return toast('已有下载任务正在进行', 'warn');
    activeId = id;
    failures = [];
    const panel = el.querySelector('#dlProgressPanel');
    if (panel) panel.style.display = '';
    el.querySelector('#dlProgressTitle').textContent = `正在安装 ${id}`;
    el.querySelector('#dlLog').innerHTML = '';
    renderFailures();
    toast(`开始下载 ${id}，请保持网络连接`, 'info', 3000);
    try {
      const res = await call('download:version', { id });
      failures = res.failures || [];
      const pill = el.querySelector('#dlProgressPill');
      pill.className = failures.length ? 'pill err' : 'pill on';
      pill.textContent = failures.length ? `${failures.length} 失败` : '完成';
      el.querySelector('#dlBar').style.width = '100%';
      toast(`${id} 安装完成${failures.length ? `（${failures.length} 个文件失败）` : ''}`, failures.length ? 'warn' : 'ok', 3600);
      renderFailures();
      if (onInstalled) onInstalled();
    } catch (err) {
      const pill = el.querySelector('#dlProgressPill');
      if (pill) {
        pill.className = 'pill err';
        pill.textContent = '失败';
      }
      toast(`下载失败：${err.message}`, 'err', 4800);
      activeId = '';
    } finally {
      versions = versions.filter((v) => v.id !== id);
      if (!failures.length) activeId = '';
      // 不整页重绘，保留进度/失败面板；只把对应的下载按钮标成已完成
      const rowBtn = el.querySelector(`[data-install="${id}"]`);
      if (rowBtn) {
        rowBtn.disabled = true;
        rowBtn.textContent = '已安装';
      }
    }
  }

  async function load() {
    loading = true;
    error = '';
    render();
    try {
      versions = await call('download:manifest');
    } catch (err) {
      error = err.message;
    } finally {
      loading = false;
      render();
    }
  }

  if (offGlobal) offGlobal();
  offGlobal = onEvent((event) => {
    if (event.type === 'download-progress') {
      const bar = el.querySelector('#dlBar');
      const pill = el.querySelector('#dlProgressPill');
      if (!bar) return;
      const pct = event.total ? Math.round((event.done / event.total) * 100) : 0;
      bar.style.width = `${pct}%`;
      if (pill) pill.textContent = `${pct}%`;
      const meta = el.querySelector('#dlMeta');
      if (meta && !event.finished) {
        const speed = Number(event.speed) || 0;
        meta.textContent = `${event.done} / ${event.total} 个文件${event.failed ? ` · 失败 ${event.failed}` : ''}${
          event.skipped ? ` · 跳过 ${event.skipped}` : ''
        } · ${speed ? `${fmtBytes(speed)}/s` : '测速中…'}`;
      }
      if (meta && event.finished) {
        meta.textContent = `全部完成：${event.done - event.failed} 成功${event.failed ? ` / ${event.failed} 失败` : ''}${
          event.bytes ? ` · 共 ${fmtBytes(event.bytes)}` : ''
        }`;
      }
    }
    if (event.type === 'download-log') {
      const box = el.querySelector('#dlLog');
      if (!box) return;
      const line = document.createElement('div');
      line.textContent = event.line;
      box.appendChild(line);
      box.scrollTop = box.scrollHeight;
    }
  });

  const originalClose = close;
  el.querySelector('[data-close]').addEventListener('click', () => {
    if (offGlobal) {
      offGlobal();
      offGlobal = null;
    }
    originalClose();
  });

  await load();
}
