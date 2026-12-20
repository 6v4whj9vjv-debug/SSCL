import { call } from '../api.js';
import { $, icon, esc, fmtBytes, timeAgo, toast, confirmDialog } from '../ui.js';

const KIND_META = {
  mods: {
    title: '模组',
    sub: '管理当前游戏目录下的模组文件，禁用后会加上 .disabled 后缀。',
    icon: 'puzzle',
    empty: '还没有安装模组，可以从社区资源里下载',
    allowToggle: true,
  },
  resourcepacks: {
    title: '资源包',
    sub: '资源包放在 .minecraft/resourcepacks，进入游戏后可在选项中启用。',
    icon: 'palette',
    empty: '还没有资源包',
    allowToggle: true,
  },
  shaderpacks: {
    title: '光影包',
    sub: '光影包放在 .minecraft/shaderpacks，需要安装对应光影加载器。',
    icon: 'sparkles',
    empty: '还没有光影包',
    allowToggle: true,
  },
  saves: {
    title: '存档',
    sub: '管理本地世界存档，删除前请确认已备份。',
    icon: 'archive',
    empty: '还没有存档',
    allowToggle: false,
  },
};

export async function mount(container, ctx) {
  const kind = ctx.id;
  const meta = KIND_META[kind];
  let keyword = '';
  let data = { dir: '', root: '', isolated: false, items: [] };
  const [versionsRes, settings] = await Promise.all([
    call('versions:list').catch(() => []),
    call('settings:get').catch(() => ({})),
  ]);
  const versions = (versionsRes || []).map((v) => ({ id: v.id, isolated: Boolean(v.raw && v.raw.ssclGameDir === 'version') }));
  let versionId = settings.resourceVersionId || settings.lastVersionId || '';
  if (!versions.some((v) => v.id === versionId)) versionId = versions[0] ? versions[0].id : '';

  async function load() {
    data = await call('content:list', { kind, versionId });
    render();
  }

  function switchVersion(next) {
    versionId = next;
    call('settings:patch', { resourceVersionId: next }).catch(() => {});
    load().catch((err) => toast(err.message, 'err'));
  }

  function render() {
    const items = data.items.filter((it) => !keyword || it.name.toLowerCase().includes(keyword.toLowerCase()));
    const enabled = data.items.filter((it) => it.enabled).length;
    container.innerHTML = `
      <div class="page-head">
        <div class="head-row">
          <div class="grow">
            <h1>${esc(meta.title)}</h1>
            <p class="page-sub">${esc(meta.sub)}</p>
          </div>
          <div class="row" style="gap:8px;padding-top:6px">
            <button class="btn" id="rOpenDir">${icon('folderOpen')}打开目录</button>
            <button class="btn ghost" id="rRefresh">${icon('refresh')}</button>
          </div>
        </div>
      </div>

      <div class="toolbar">
        <select class="input" id="rVersion" style="width:230px" title="资源内容跟随所选游戏版本">
          <option value="">全局目录（不跟随版本）</option>
          ${versions
            .map((v) => `<option value="${esc(v.id)}" ${v.id === versionId ? 'selected' : ''}>${esc(v.id)}</option>`)
            .join('')}
        </select>
        <div class="search-box">${icon('search')}
          <input class="input" id="rSearch" placeholder="搜索${esc(meta.title)}" value="${esc(keyword)}">
        </div>
        <span class="text-xs muted">共 ${data.items.length} 项，已启用 ${enabled} 项</span>
      </div>

      <p class="text-xs muted" style="margin:10px 0 0;line-height:1.8">
        目录：<span class="mono">${esc(data.dir)}</span>${data.isolated ? ' <span class="tag">版本隔离</span>' : ' <span class="tag">共享全局目录</span>'}
      </p>

      <div class="list">
        ${
          items.length
            ? items
                .map(
                  (it) => `<div class="list-row ${it.enabled ? '' : 'off'}">
                    <div class="badge">${icon(it.isDir ? 'folder' : meta.icon === 'archive' ? 'archive' : meta.icon)}</div>
                    <div class="info">
                      <div class="title nowrap">${esc(it.name)}
                        ${meta.allowToggle ? `<span class="tag">${it.enabled ? '已启用' : '已禁用'}</span>` : ''}
                      </div>
                      <div class="sub">
                        <span>${fmtBytes(it.size)}</span>
                        <span>${timeAgo(it.mtime)}</span>
                      </div>
                    </div>
                    <div class="actions">
                      ${meta.allowToggle ? `<button class="btn sm ${it.enabled ? '' : 'primary'}" data-toggle="${esc(it.path)}">${it.enabled ? '禁用' : '启用'}</button>` : ''}
                      <button class="btn sm ghost" data-open="${esc(it.path)}" title="在资源管理器中显示">${icon('folderOpen')}</button>
                      <button class="btn sm ghost" data-del="${esc(it.path)}" title="删除">${icon('trash')}</button>
                    </div>
                  </div>`,
                )
                .join('')
            : `<div class="empty">${icon(meta.icon)}<div>${esc(meta.empty)}</div></div>`
        }
      </div>`;

    $('#rVersion', container).addEventListener('change', (e) => switchVersion(e.target.value));
    $('#rOpenDir', container).addEventListener('click', async () => {
      await call('content:open-dir', { kind, versionId });
      load();
    });
    $('#rRefresh', container).addEventListener('click', load);
    $('#rSearch', container).addEventListener('input', (e) => {
      keyword = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const input = $('#rSearch', container);
      input.focus();
      input.setSelectionRange(pos, pos);
    });

    container.querySelectorAll('[data-toggle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await call('content:toggle', { path: btn.dataset.toggle });
          toast(`已${res.path.endsWith('.disabled') ? '禁用' : '启用'}该文件`, 'ok');
          load();
        } catch (err) {
          toast(err.message, 'err');
        }
      });
    });
    container.querySelectorAll('[data-open]').forEach((btn) => {
      btn.addEventListener('click', () => call('content:reveal', { path: btn.dataset.open }));
    });
    container.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const target = btn.dataset.del;
        const yes = await confirmDialog({
          title: '删除文件',
          message: `确定删除「${target.split('\\').pop()}」吗？此操作不可恢复。`,
          confirmText: '删除',
          danger: true,
        });
        if (!yes) return;
        await call('content:delete', { path: target });
        toast('已删除', 'ok');
        load();
      });
    });
  }

  await load();
  return {
    onEvent(event) {
      if (event.type === 'download-progress' || event.type === 'mod-log') load();
    },
  };
}
