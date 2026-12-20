import { call } from '../api.js';
import { $, icon, esc, toast, confirmDialog, openModal } from '../ui.js';
import { loadImage, drawBody } from '../skinrender.js';

const PALETTE = [
  '#ffffff', '#e6e2ff', '#b9a8ff', '#8b7cf0', '#5b4bbf', '#2b2160', '#1b1436', '#000000',
  '#f6d3b0', '#e0b088', '#b98a63', '#8a5f3f', '#5c3d28', '#c94f4f', '#f0a419', '#f7e05a',
  '#3aa675', '#2b8a8a', '#4b9fd8', '#4b5f92', '#8e6ad6', '#d86ab0', '#9aa4b8', '#4a4f5c',
];

const TABS = [
  { id: 'editor', label: '自制皮肤', icon: 'palette' },
  { id: 'online', label: '在线皮肤库', icon: 'globe' },
  { id: 'favorites', label: '我的收藏', icon: 'star' },
];

function isMsa(settings) {
  return settings.account && settings.account.type === 'msa';
}

/* --------------------------- 自制皮肤编辑器 --------------------------- */

function openEditor({ settings, basePath, onSaved }) {
  const accountName = (settings.account && settings.account.name) || 'Steve';
  openModal({
    title: '自制皮肤',
    wide: true,
    body: `<div class="skin-editor">
      <div class="editor-stage">
        <canvas id="edCanvas" width="64" height="64"></canvas>
        <div class="editor-hint">按住鼠标左键涂抹；右上角按钮可切换工具</div>
      </div>
      <div class="editor-side">
        <div class="field">
          <label>颜色</label>
          <div class="row" style="gap:8px">
            <input type="color" id="edColor" value="#8b7cf0" />
            <button class="btn sm ghost" id="edPencil">${icon('save')}画笔</button>
            <button class="btn sm ghost" id="edEraser">橡皮</button>
            <button class="btn sm ghost" id="edPicker">${icon('search')}取色</button>
          </div>
        </div>
        <div class="swatches" id="edSwatches"></div>
        <div class="row" style="gap:8px">
          <button class="btn sm ghost grow" id="edUndo">${icon('refresh')}撤销</button>
          <button class="btn sm ghost grow" id="edClear">${icon('trash')}清空</button>
        </div>
        <div class="field">
          <label>皮肤名称</label>
          <input class="input" id="edName" value="my-skin-${Date.now().toString().slice(-5)}" maxlength="24" />
        </div>
        <div class="field">
          <label>手臂模型</label>
          <select class="input" id="edVariant">
            <option value="classic">经典（4px 手臂）</option>
            <option value="slim">纤细（3px 手臂）</option>
          </select>
        </div>
        <div class="editor-preview">
          <canvas id="edPreview" width="16" height="32"></canvas>
          <div class="text-xs muted">实时预览</div>
        </div>
      </div>
    </div>`,
    footer: `<button class="btn ghost" data-close>取消</button>
             <button class="btn primary" id="edSave">${icon('check')}保存并应用</button>`,
    onMount(el, close) {
      const cvs = el.querySelector('#edCanvas');
      const ctx = cvs.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      const preview = el.querySelector('#edPreview');
      const colorInput = el.querySelector('#edColor');
      let color = colorInput.value;
      let mode = 'pencil';
      let drawing = false;
      let last = null;
      const history = [];

      const swatches = el.querySelector('#edSwatches');
      swatches.innerHTML = PALETTE.map(
        (c) => `<button class="swatch" data-color="${c}" style="background:${c}" title="${c}"></button>`,
      ).join('');
      swatches.querySelectorAll('[data-color]').forEach((btn) => {
        btn.addEventListener('click', () => {
          color = btn.dataset.color;
          colorInput.value = color;
        });
      });

      const setMode = (next) => {
        mode = next;
        el.querySelector('#edPencil').classList.toggle('primary', next === 'pencil');
        el.querySelector('#edEraser').classList.toggle('primary', next === 'eraser');
        el.querySelector('#edPicker').classList.toggle('primary', next === 'pick');
      };
      setMode('pencil');
      el.querySelector('#edPencil').addEventListener('click', () => setMode('pencil'));
      el.querySelector('#edEraser').addEventListener('click', () => setMode('eraser'));
      el.querySelector('#edPicker').addEventListener('click', () => setMode('pick'));
      colorInput.addEventListener('input', () => {
        color = colorInput.value;
      });

      const refreshPreview = () => {
        try {
          drawBody(preview, cvs, 7);
        } catch (_) {
          /* ignore */
        }
      };

      const pushHistory = () => {
        try {
          history.push(ctx.getImageData(0, 0, 64, 64));
          if (history.length > 40) history.shift();
        } catch (_) {
          /* ignore */
        }
      };

      const pixAt = (event) => {
        const rect = cvs.getBoundingClientRect();
        const x = Math.floor(((event.clientX - rect.left) / rect.width) * 64);
        const y = Math.floor(((event.clientY - rect.top) / rect.height) * 64);
        if (x < 0 || y < 0 || x > 63 || y > 63) return null;
        return { x, y };
      };

      const paint = (p) => {
        if (!p) return;
        if (mode === 'pick') {
          const d = ctx.getImageData(p.x, p.y, 1, 1).data;
          if (d[3] > 0) {
            color = `#${[d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
            colorInput.value = color;
          }
          setMode('pencil');
          return;
        }
        if (mode === 'eraser') ctx.clearRect(p.x, p.y, 1, 1);
        else {
          ctx.fillStyle = color;
          ctx.fillRect(p.x, p.y, 1, 1);
        }
        refreshPreview();
      };

      // 鼠标拖拽时补齐中间像素，避免断线
      const stroke = (p) => {
        if (!last || (!last.x && !last.y && !p.x && !p.y)) {
          paint(p);
        } else {
          let x0 = last.x;
          let y0 = last.y;
          const dx = Math.abs(p.x - x0);
          const dy = Math.abs(p.y - y0);
          const sx = x0 < p.x ? 1 : -1;
          const sy = y0 < p.y ? 1 : -1;
          let err = dx - dy;
          for (let i = 0; i < 200; i += 1) {
            paint({ x: x0, y: y0 });
            if (x0 === p.x && y0 === p.y) break;
            const e2 = err * 2;
            if (e2 > -dy) {
              err -= dy;
              x0 += sx;
            }
            if (e2 < dx) {
              err += dx;
              y0 += sy;
            }
          }
        }
        last = p;
      };

      cvs.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        cvs.setPointerCapture(e.pointerId);
        pushHistory();
        drawing = true;
        last = null;
        const p = pixAt(e);
        if (p) {
          last = p;
          paint(p);
        }
      });
      cvs.addEventListener('pointermove', (e) => {
        if (!drawing) return;
        const p = pixAt(e);
        if (p) stroke(p);
      });
      const endStroke = () => {
        drawing = false;
        last = null;
      };
      cvs.addEventListener('pointerup', endStroke);
      cvs.addEventListener('pointercancel', endStroke);

      el.querySelector('#edUndo').addEventListener('click', () => {
        const prev = history.pop();
        if (!prev) return toast('没有可撤销的操作', 'info', 1400);
        ctx.putImageData(prev, 0, 0);
        refreshPreview();
      });
      el.querySelector('#edClear').addEventListener('click', () => {
        pushHistory();
        ctx.clearRect(0, 0, 64, 64);
        refreshPreview();
      });

      (async () => {
        if (basePath) {
          try {
            const data = await call('skin:load', { filePath: basePath });
            const img = await loadImage(data.dataUrl);
            ctx.clearRect(0, 0, 64, 64);
            ctx.drawImage(img, 0, 0, 64, Math.min(64, img.height));
          } catch (_) {
            /* ignore */
          }
        }
        refreshPreview();
      })();

      el.querySelector('#edSave').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        const name = (el.querySelector('#edName').value || `my-skin-${Date.now()}`).trim();
        const variant = el.querySelector('#edVariant').value;
        try {
          const dataUrl = cvs.toDataURL('image/png');
          const saved = await call('skin:save-data', { dataUrl, name });
          const res = await call('skin:apply', { filePath: saved.path, name, variant });
          reportApply(res, variant);
          close();
          if (onSaved) onSaved(saved.path);
        } catch (err) {
          toast(`保存失败：${err.message}`, 'err', 4000);
          btn.disabled = false;
        }
      });
    },
  });
}

function reportApply(res, variant) {
  if (res.uploaded) toast('皮肤已上传到你的正版账号', 'ok', 3200);
  else if (res.uploadError) toast(`已绑定到本地，在线同步失败：${res.uploadError}`, 'warn', 4200);
  else toast(`已应用到当前账户（${variant === 'slim' ? '纤细' : '经典'}模型）`, 'ok');
}

/* ------------------------------ 页面主体 ------------------------------ */

export async function mount(container, ctx) {
  let skins = await call('skin:list');
  let settings = await call('settings:get');
  let tab = 'editor';
  let current = settings.account.skin || (skins[0] ? skins[0].path : '');
  let online = { items: [], page: 1, lastPage: 1, keyword: '', loading: false, loaded: false };

  const mineList = () => (settings.skinMine || []).filter((p) => skins.some((s) => s.path === p));
  const favList = () => (settings.skinFavorites || []).filter((p) => skins.some((s) => s.path === p));
  const isFav = (p) => (settings.skinFavorites || []).includes(p);
  const nameOf = (p) => (skins.find((s) => s.path === p) || {}).name || p.split('\\').pop().replace(/\.png$/i, '');

  async function refresh() {
    skins = await call('skin:list');
    settings = await call('settings:get');
  }

  async function patchSettings(patch) {
    settings = await call('settings:patch', patch);
  }

  async function toggleFavorite(path) {
    const list = (settings.skinFavorites || []).slice();
    const index = list.indexOf(path);
    if (index >= 0) list.splice(index, 1);
    else list.unshift(path);
    await patchSettings({ skinFavorites: list });
    toast(index >= 0 ? '已取消收藏' : '已加入收藏', 'ok', 1600);
    render();
  }

  async function applySkin(path) {
    const variant = settings.account.skinVariant || 'classic';
    const res = await call('skin:apply', { filePath: path, name: nameOf(path), variant });
    await refresh();
    current = path;
    reportApply(res, variant);
    render();
  }

  async function deleteSkin(path) {
    const yes = await confirmDialog({
      title: '删除皮肤',
      message: `确定删除「${nameOf(path)}」吗？`,
      confirmText: '删除',
      danger: true,
    });
    if (!yes) return;
    await call('skin:delete', { filePath: path });
    await patchSettings({
      skinMine: (settings.skinMine || []).filter((p) => p !== path),
      skinFavorites: (settings.skinFavorites || []).filter((p) => p !== path),
    });
    await refresh();
    if (current === path) current = skins[0] ? skins[0].path : '';
    toast('已删除', 'ok');
    render();
  }

  function gridHtml(paths, { empty } = {}) {
    if (!paths.length) {
      return `<div class="empty">${icon('image')}<div>${esc(empty || '这里还没有皮肤')}</div></div>`;
    }
    return `<div class="skin-grid">${paths
      .map(
        (p) => `<div class="skin-item ${p === current ? 'active' : ''}" data-pick="${esc(p)}">
          <canvas data-thumb="${esc(p)}" width="8" height="8"></canvas>
          <div class="n nowrap">${esc(nameOf(p))}</div>
          <div class="row" style="gap:4px;margin-top:4px">
            <button class="btn sm ghost" data-apply="${esc(p)}" title="应用到账户">${icon('check')}</button>
            <button class="btn sm ghost" data-fav="${esc(p)}" title="${isFav(p) ? '取消收藏' : '收藏'}">${icon('star')}</button>
            <button class="btn sm ghost" data-del="${esc(p)}" title="删除">${icon('trash')}</button>
          </div>
        </div>`,
      )
      .join('')}</div>`;
  }

  function editorTabHtml() {
    const list = mineList();
    return `
      <div class="skin-layout">
        <div class="panel">
          <div class="panel-head"><h3>预览</h3><div class="grow"></div><span class="pill" id="skPill">${
            current ? esc(nameOf(current)) : '无'
          }</span></div>
          <div class="pad">
            <div class="skin-stage">
              ${current ? '<canvas id="skCanvas" width="16" height="32"></canvas>' : `<div class="empty">${icon('user')}<div>还没有选择皮肤</div></div>`}
            </div>
            <div class="inline-actions mt-14">
              <button class="btn primary grow" id="skApply" ${current ? '' : 'disabled'}>${icon('check')}应用到账户</button>
              <button class="btn ghost" id="skEdit" ${current ? '' : 'disabled'}>${icon('palette')}以此为基础改</button>
            </div>
            <div class="text-xs muted" style="margin-top:10px">
              当前账户：${esc(settings.account.name)}（${isMsa(settings) ? '正版账户，应用时会同步上传' : '离线账户，仅本地生效'}）
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h3>我的自制皮肤</h3><div class="grow"></div>
            <button class="btn sm primary" id="skNew">${icon('plus')}新建皮肤</button>
          </div>
          <div class="pad">
            ${gridHtml(list, { empty: '还没有自制皮肤，点「新建皮肤」画一个，或用下方导入 PNG' })}
            <div class="inline-actions mt-14">
              <button class="btn grow" id="skImport">${icon('upload')}导入 PNG 皮肤</button>
              <button class="btn ghost" id="skRefresh">${icon('refresh')}刷新</button>
            </div>
          </div>
        </div>
      </div>`;
  }

  function onlineTabHtml() {
    return `
      <div class="panel">
        <div class="panel-head">
          <h3>LittleSkin 在线皮肤库</h3>
          <div class="grow"></div>
          <span class="text-xs muted">收藏只会下载文件到本地，不会改动当前皮肤</span>
        </div>
        <div class="pad">
          <div class="row" style="gap:8px">
            <input class="input grow" id="olKeyword" placeholder="搜索皮肤关键词，例如 少女 / knight / 圣诞" value="${esc(online.keyword)}" />
            <button class="btn primary" id="olSearch">${icon('search')}搜索</button>
            <button class="btn ghost" id="olMore" ${online.items.length && online.page < online.lastPage ? '' : 'disabled'}>下一页</button>
          </div>
          <div id="olResult" style="margin-top:14px">${onlineHtml()}</div>
        </div>
      </div>`;
  }

  function onlineHtml() {
    if (online.loading) return `<div class="empty" style="padding:24px 0">${icon('refresh')}<div>正在从皮肤库拉取…</div></div>`;
    if (!online.items.length) {
      return `<div class="empty" style="padding:24px 0">${icon('globe')}<div>输入关键词后回车即可搜索在线皮肤</div></div>`;
    }
    return `<div class="skin-grid online-grid">${online.items
      .map(
        (item) => `<div class="skin-item online" data-tid="${item.tid}" title="${esc(item.name)}">
          <img src="${esc(item.preview)}" alt="${esc(item.name)}" loading="lazy" draggable="false" />
          <div class="n nowrap">${esc(item.name)}</div>
          <div class="n nowrap" style="opacity:.65">${esc(item.uploader)} · ♥ ${item.likes}</div>
          <button class="btn sm primary" data-dl="${item.tid}">下载并应用</button>
          <button class="btn sm ghost" data-star="${item.tid}" style="margin-top:4px">${icon('star')}收藏</button>
        </div>`,
      )
      .join('')}</div>`;
  }

  function favoritesTabHtml() {
    const favs = favList();
    const others = skins.map((s) => s.path).filter((p) => !favs.includes(p));
    return `
      <div class="panel">
        <div class="panel-head"><h3>我的收藏</h3><div class="grow"></div><span class="text-xs muted">${favs.length} 个</span></div>
        <div class="pad">
          ${gridHtml(favs, { empty: '还没有收藏的皮肤。在「自制皮肤」或「在线皮肤库」里点星标即可收藏' })}
        </div>
      </div>
      <div class="panel" style="margin-top:16px">
        <div class="panel-head"><h3>全部本地皮肤</h3><div class="grow"></div><span class="text-xs muted">${skins.length} 个</span></div>
        <div class="pad">
          ${gridHtml(others, { empty: '没有其他本地皮肤，可以用「导入 PNG」添加' })}
        </div>
      </div>`;
  }

  function bodyHtml() {
    if (tab === 'editor') return editorTabHtml();
    if (tab === 'online') return onlineTabHtml();
    return favoritesTabHtml();
  }

  async function render() {
    container.innerHTML = `
      <div class="page-head">
        <div class="head-row">
          <div class="grow">
            <h1>皮肤</h1>
            <p class="page-sub">自制皮肤、在线皮肤库、我的收藏分成三页，各自独立管理。</p>
          </div>
        </div>
      </div>

      <div class="tabs" id="skTabs" style="margin-top:12px">
        ${TABS.map(
          (t) => `<button data-tab="${t.id}" class="${t.id === tab ? 'active' : ''}">
            ${icon(t.icon, 'style="width:13px;height:13px;display:inline-block;vertical-align:-2px;margin-right:5px"')}${t.label}
          </button>`,
        ).join('')}
      </div>

      <div id="skBody" style="margin-top:16px">${bodyHtml()}</div>`;

    container.querySelectorAll('#skTabs button').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (tab === btn.dataset.tab) return;
        tab = btn.dataset.tab;
        render();
      });
    });

    // 缩略图
    for (const thumb of container.querySelectorAll('[data-thumb]')) {
      try {
        const data = await call('skin:load', { filePath: thumb.dataset.thumb });
        const img = await loadImage(data.dataUrl);
        const c = thumb;
        c.width = 8;
        c.height = 8;
        const ctx2 = c.getContext('2d');
        ctx2.imageSmoothingEnabled = false;
        ctx2.drawImage(img, 8, 8, 8, 8, 0, 0, 8, 8);
      } catch (_) {
        /* ignore */
      }
    }

    container.querySelectorAll('[data-pick]').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        current = el.dataset.pick;
        render();
      });
    });
    container.querySelectorAll('[data-fav]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleFavorite(btn.dataset.fav);
      });
    });
    container.querySelectorAll('[data-apply]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        applySkin(btn.dataset.apply);
      });
    });
    container.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteSkin(btn.dataset.del);
      });
    });

    if (tab === 'editor') {
      const canvas = $('#skCanvas', container);
      if (canvas && current) {
        try {
          const data = await call('skin:load', { filePath: current });
          const img = await loadImage(data.dataUrl);
          drawBody(canvas, img, 10);
        } catch (err) {
          toast(`皮肤渲染失败：${err.message}`, 'err');
        }
      }
      $('#skNew', container).addEventListener('click', () => {
        openEditor({
          settings,
          basePath: '',
          onSaved: async (savedPath) => {
            await patchSettings({ skinMine: [savedPath, ...(settings.skinMine || []).filter((p) => p !== savedPath)] });
            await refresh();
            current = savedPath;
            render();
          },
        });
      });
      const editBtn = $('#skEdit', container);
      if (editBtn)
        editBtn.addEventListener('click', () => {
          openEditor({
            settings,
            basePath: current,
            onSaved: async (savedPath) => {
              await patchSettings({ skinMine: [savedPath, ...(settings.skinMine || []).filter((p) => p !== savedPath)] });
              await refresh();
              current = savedPath;
              render();
            },
          });
        });
      $('#skApply', container).addEventListener('click', () => {
        if (current) applySkin(current);
      });
      $('#skImport', container).addEventListener('click', async () => {
        const res = await call('skin:import');
        if (res.canceled) return;
        await refresh();
        current = res.path;
        toast('皮肤已导入', 'ok');
        render();
      });
      $('#skRefresh', container).addEventListener('click', async () => {
        await refresh();
        render();
      });
    }

    if (tab === 'online') bindOnline();
  }

  /* --------------------------- 在线皮肤库交互 --------------------------- */

  function bindOnline() {
    const box = $('#olResult', container);

    const doSearch = async (page = 1) => {
      online.keyword = $('#olKeyword', container).value.trim();
      online.loading = true;
      box.innerHTML = onlineHtml();
      try {
        const res = await call('skin:search-online', { keyword: online.keyword, page });
        online = {
          items: page === 1 ? res.items : online.items.concat(res.items),
          page: res.page,
          lastPage: res.lastPage,
          keyword: online.keyword,
          loading: false,
          loaded: true,
        };
        if (!online.items.length) toast('没有搜到相关皮肤，换个关键词试试', 'info');
      } catch (err) {
        online.loading = false;
        toast(`皮肤库搜索失败：${err.message}`, 'err', 4000);
      }
      paint();
    };

    const paint = () => {
      box.innerHTML = onlineHtml();
      const more = $('#olMore', container);
      if (more) more.disabled = !(online.items.length && online.page < online.lastPage);
      bindCards();
    };

    const bindCards = () => {
      box.querySelectorAll('[data-dl]').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const tid = btn.dataset.dl;
          const item = online.items.find((i) => String(i.tid) === String(tid));
          btn.disabled = true;
          btn.textContent = '下载中…';
          try {
            const file = await call('skin:download-online', { tid, name: item ? item.name : '' });
            const res = await call('skin:apply', {
              filePath: file.path,
              name: file.name,
              variant: file.type === 'alex' ? 'slim' : 'classic',
            });
            await refresh();
            current = file.path;
            reportApply(res, file.type === 'alex' ? 'slim' : 'classic');
            render();
          } catch (err) {
            btn.disabled = false;
            btn.textContent = '下载并应用';
            toast(`下载失败：${err.message}`, 'err', 4000);
          }
        });
      });
      box.querySelectorAll('[data-star]').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const tid = btn.dataset.star;
          const item = online.items.find((i) => String(i.tid) === String(tid));
          btn.disabled = true;
          btn.textContent = '收藏中…';
          try {
            const file = await call('skin:download-online', { tid, name: item ? item.name : '' });
            await patchSettings({ skinFavorites: [file.path, ...(settings.skinFavorites || []).filter((p) => p !== file.path)] });
            await refresh();
            btn.textContent = '已收藏';
            toast('已下载并加入收藏，去「我的收藏」查看', 'ok', 2600);
          } catch (err) {
            btn.disabled = false;
            btn.textContent = '收藏';
            toast(`收藏失败：${err.message}`, 'err', 4000);
          }
        });
      });
    };

    $('#olSearch', container).addEventListener('click', () => doSearch(1));
    $('#olKeyword', container).addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doSearch(1);
    });
    $('#olMore', container).addEventListener('click', () => doSearch(online.page + 1));
    bindCards();
    if (!online.loaded && !online.loading) doSearch(1);
  }

  await render();
  return { onEvent() {} };
}
