import { call } from '../api.js';
import { $, icon, esc, fmtBytes, toast } from '../ui.js';

// 启动日志：一次启动一个文件，启动器阶段 + 游戏 stdout/stderr 在同一条时间线上
export async function mount(container, ctx) {
  let data = await call('logs:sessions');
  let active = (data.sessions && data.sessions[0] && data.sessions[0].path) || data.latest || '';
  let text = '';

  const fmtTime = (ms) => {
    if (!ms) return '—';
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };

  async function loadText() {
    if (!active) {
      text = '（还没有启动日志，启动一次游戏就会生成）';
      return;
    }
    const res = await call('logs:read', { file: active }).catch((err) => ({ text: `读取失败：${err.message}` }));
    text = res.text || '';
  }

  async function refresh() {
    data = await call('logs:sessions');
    if (!active && data.sessions.length) active = data.sessions[0].path;
    await loadText();
    render();
  }

  function render() {
    const sessions = data.sessions || [];
    container.innerHTML = `
      <div class="page-head">
        <div class="head-row">
          <div class="grow">
            <h1>启动日志</h1>
            <p class="page-sub">每次启动一个文件，启动器阶段和游戏输出写在一起，时间线对得上</p>
          </div>
          <div class="row" style="gap:8px;padding-top:6px">
            <button class="btn" id="lgOpen">${icon('folderOpen')}打开日志目录</button>
            <button class="btn ghost" id="lgRefresh">${icon('refresh')}</button>
          </div>
        </div>
      </div>

      <div class="logs-layout">
        <section class="panel">
          <div class="panel-head"><h3>启动会话</h3><div style="flex:1"></div><span class="text-xs muted">${sessions.length} 条</span></div>
          <div class="list logs-list">
            ${
              sessions.length
                ? sessions
                    .map(
                      (item) => `<button class="list-row logs-row ${item.path === active ? 'is-active' : ''}" data-pick="${esc(item.path)}">
                        <div class="badge">${esc((item.versionId || 'MC').slice(0, 2))}</div>
                        <div class="info">
                          <div class="title">${esc(item.versionId)}</div>
                          <div class="sub"><span>${fmtTime(item.startedAt)}</span><span>${fmtBytes(item.size)}</span></div>
                        </div>
                      </button>`,
                    )
                    .join('')
                : `<div class="empty">${icon('archive')}<div>还没有启动日志</div><div class="text-xs muted">启动一次游戏后，这里会出现本次会话的完整日志</div></div>`
            }
          </div>
        </section>

        <section class="panel logs-viewer">
          <div class="panel-head">
            <h3>${active ? esc(active.split(/[\\/]/).pop()) : '内容'}</h3>
            <div style="flex:1"></div>
            <button class="btn sm ghost" id="lgReveal" ${active ? '' : 'disabled'}>${icon('external')}在文件夹中显示</button>
            <button class="btn sm ghost" id="lgCopy" ${active ? '' : 'disabled'}>${icon('copy')}复制路径</button>
          </div>
          <div class="pad" style="padding-top:8px">
            <pre class="console log-viewer" id="lgText">${esc(text)}</pre>
          </div>
        </section>
      </div>`;

    container.querySelectorAll('[data-pick]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        active = btn.dataset.pick;
        await loadText();
        render();
      });
    });
    $('#lgOpen', container).addEventListener('click', async () => {
      const dir = await call('logs:open');
      toast(`已打开日志目录：${dir}`, 'info', 3200);
    });
    $('#lgRefresh', container).addEventListener('click', refresh);
    const reveal = $('#lgReveal', container);
    if (reveal) {
      reveal.addEventListener('click', () => call('logs:reveal', { file: active }).catch(() => {}));
    }
    const copy = $('#lgCopy', container);
    if (copy) {
      copy.addEventListener('click', async () => {
        await navigator.clipboard.writeText(active).catch(() => {});
        toast('日志路径已复制', 'ok', 2000);
      });
    }
    const pre = $('#lgText', container);
    if (pre) pre.scrollTop = pre.scrollHeight;
  }

  await loadText();
  render();

  return {
    onEvent(event) {
      if (!event) return;
      if (event.type === 'launch-exit' || event.type === 'launch-ready' || event.type === 'launch-started') {
        refresh().catch(() => {});
      }
    },
    destroy() {},
  };
}
