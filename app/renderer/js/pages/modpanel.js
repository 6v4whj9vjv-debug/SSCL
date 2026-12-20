import { call } from '../api.js';
import { $, icon, esc, fmtBytes, toast, openModal } from '../ui.js';

const TABS = [
  { id: 'modpack', label: '整合包', icon: 'archive' },
  { id: 'mod', label: '模组', icon: 'puzzle' },
  { id: 'shader', label: '光影包', icon: 'sparkles' },
  { id: 'resourcepack', label: '资源包', icon: 'palette' },
  { id: 'datapack', label: '数据包', icon: 'save' },
  { id: 'world', label: '世界/地图', icon: 'gamepad' },
];

const LOADER_LABEL = { fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt' };

const state = {
  type: 'modpack',
  keyword: '',
  gameVersion: '',
  versionId: '',
  loader: '',
  sort: 'relevance',
  offset: 0,
  hits: [],
  total: 0,
  loading: false,
  installing: null,
  progress: '',
  versions: [],
  gameVersions: [],
  saves: [],
  stats: null,
  source: 'modrinth',
  modsDir: '',
  isolated: false,
  timer: null,
};

let root = null;
let ctxRef = null;

// 从版本信息里推断真实的 Minecraft 版本号，用于 Modrinth 过滤
function detectMcVersion(v) {
  const plain = (s) => (/^\d+\.\d+(\.\d+)?$/.test(String(s || '')) ? String(s) : '');
  if (plain(v.inheritsFrom)) return v.inheritsFrom;
  if (plain(v.id)) return v.id;
  const text = JSON.stringify(v.raw || {});
  const fml = text.match(/"--fml\.mcVersion"\s*,\s*"([^"]+)"/);
  if (fml) return fml[1];
  const forge = text.match(/net\.minecraftforge:forge:(\d+\.\d+(?:\.\d+)?)-/);
  if (forge) return forge[1];
  const neo = text.match(/net\.neoforged:neoforge:(\d+)\.(\d+)/);
  if (neo) return `1.${neo[1]}.${neo[2]}`;
  return '';
}

export async function mount(container, ctx) {
  root = container;
  ctxRef = ctx;
  const [versions, settings, gameVersions] = await Promise.all([
    call('versions:list'),
    call('settings:get'),
    call('hub:game-versions').catch(() => []),
  ]);
  state.versions = (versions || []).filter((v) => !v.corrupted).map((v) => ({
    id: v.id,
    mc: v.mcVersion || detectMcVersion(v),
    loader: (v.loader && v.loader.key) || '',
    isolated: v.isolated != null ? Boolean(v.isolated) : Boolean(v.raw && v.raw.ssclGameDir === 'version'),
  }));
  state.gameVersions = Array.isArray(gameVersions) ? gameVersions : [];
  // 安装目标 = 本机已有实例；下拉里只列可用实例，不再把实例混进"游戏版本"
  const preferred =
    state.versions.find((v) => v.id === settings.lastVersionId) ||
    state.versions.find((v) => !v.isolated) ||
    state.versions[0];
  state.versionId = preferred ? preferred.id : '';
  const preferredMc =
    (preferred && state.gameVersions.includes(preferred.mc) && preferred.mc) || state.gameVersions[0] || (preferred && preferred.mc) || '';
  state.gameVersion = preferredMc;
  if (preferred && preferred.loader) state.loader = preferred.loader;
  renderShell();
  await Promise.all([refreshStats(), loadSaves(), search()]);
  return {
    onEvent(event) {
      handleEvent(event);
    },
    destroy() {
      if (state.timer) clearTimeout(state.timer);
    },
  };
}

function handleEvent(event) {
  if (!event || !event.type) return;
  if (event.type === 'hub-progress' && state.installing && event.projectId === state.installing) {
    if (event.phase === 'files' && event.total) {
      const speed = Number(event.speed) || 0;
      state.progress = `${Math.round((event.done / event.total) * 100)}%${speed ? ` · ${fmtBytes(speed)}/s` : ''}`;
    } else if (event.phase === 'pack' && event.total) {
      state.progress = `${Math.round((event.received / event.total) * 100)}%`;
    }
    paintInstallButton();
  }
  if (event.type === 'hub-log') {
    const line = event.line;
    if (state.installing) {
      const btn = root.querySelector(`[data-install="${state.installing}"]`);
      if (btn) btn.title = line;
    }
  }
}

/* --------------------------------- 骨架 --------------------------------- */

function renderShell() {
  root.innerHTML = `
    <div class="page-head">
      <div class="head-row">
        <div class="grow">
          <h1>MOD 面板</h1>
          <p class="page-sub">按类型浏览整合包、模组、光影包、资源包与数据包，选中直接装到对应目录。</p>
        </div>
        <div class="row" style="gap:8px;padding-top:6px">
          <button class="btn" id="mpOpenDir">${icon('folderOpen')}打开目录</button>
          <button class="btn ghost" id="mpRefresh">${icon('refresh')}</button>
        </div>
      </div>
    </div>

    <div class="tabs" id="mpTabs" style="margin-top:16px">
      ${TABS.map(
        (tab) => `<button data-type="${tab.id}" class="${tab.id === state.type ? 'active' : ''}">
          ${icon(tab.icon, 'style="width:13px;height:13px;display:inline-block;vertical-align:-2px;margin-right:5px"')}${tab.label}
        </button>`,
      ).join('')}
    </div>

    <div class="stats-row" id="mpStats"></div>
    <div class="row" id="mpTargetRow" style="gap:8px;margin:-6px 0 12px;flex-wrap:wrap;align-items:center">
      <span class="text-xs muted">安装到</span>
      <select class="input" id="mpTargetVersion" style="width:250px"></select>
      <span class="text-xs muted" id="mpTarget"></span>
    </div>

    <div class="toolbar">
      <div class="search-box" style="flex:0 0 230px">${icon('search')}
        <input class="input" id="mpSearch" placeholder="搜索项目名称 / 关键词">
      </div>
      <select class="input" id="mpSource" style="width:150px" title="资源下载源；Modrinth 官方不稳时会自动走国内镜像">
        <option value="modrinth">Modrinth</option>
        <option value="curseforge">CurseForge</option>
      </select>
      <select class="input" id="mpVersion" style="width:150px" title="按游戏版本筛选资源；只列可选版本，不列本机已装实例"></select>
      <select class="input" id="mpLoader" style="width:120px">
        <option value="">全部加载器</option>
        <option value="fabric">Fabric</option>
        <option value="forge">Forge</option>
        <option value="neoforge">NeoForge</option>
        <option value="quilt">Quilt</option>
      </select>
      <select class="input" id="mpSort" style="width:120px">
        <option value="relevance">相关度</option>
        <option value="downloads">下载量</option>
        <option value="newest">最新发布</option>
        <option value="updated">最近更新</option>
      </select>
      <div class="grow"></div>
      <span class="text-xs muted" id="mpCount"></span>
    </div>

    <div class="res-grid" id="mpResults"></div>
    <div class="row" style="justify-content:center;margin-top:16px">
      <button class="btn ghost" id="mpMore">加载更多</button>
    </div>
    <p class="text-xs muted" style="margin-top:18px;line-height:1.8" id="mpHint"></p>
  `;

  root.querySelectorAll('#mpTabs button').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.type === btn.dataset.type) return;
      state.type = btn.dataset.type;
      root.querySelectorAll('#mpTabs button').forEach((b) => b.classList.toggle('active', b === btn));
      syncControls();
      search();
    });
  });

  const versionSel = $('#mpVersion', root);
  versionSel.innerHTML = ['<option value="">全部游戏版本</option>']
    .concat(
      state.gameVersions.map(
        (mc) => `<option value="${esc(mc)}" ${mc === state.gameVersion ? 'selected' : ''}>${esc(mc)}</option>`,
      ),
    )
    .join('');
  versionSel.addEventListener('change', () => {
    state.gameVersion = versionSel.value;
    // 本机正好有同 MC 版本的实例时，自动把安装目标切过去（PCL 也是这么干的）
    const same = state.versions.find((v) => v.mc && v.mc === state.gameVersion);
    if (same) {
      state.versionId = same.id;
      const targetSel = $('#mpTargetVersion', root);
      if (targetSel) targetSel.value = same.id;
      if (same.loader && !state.loader) {
        state.loader = same.loader;
        const loaderSel = $('#mpLoader', root);
        if (loaderSel) loaderSel.value = same.loader;
      }
      refreshStats();
      loadSaves();
    }
    renderTarget();
    search();
  });

  const targetSel = $('#mpTargetVersion', root);
  targetSel.innerHTML = state.versions.length
    ? state.versions
        .map((v) => {
          const mc = v.mc && v.mc !== v.id ? ` · MC ${v.mc}` : '';
          const mode = v.isolated ? '独立 mods' : '共用 mods';
          return `<option value="${esc(v.id)}" ${v.id === state.versionId ? 'selected' : ''}>${esc(v.id + mc)} · ${esc(mode)}</option>`;
        })
        .join('')
    : '<option value="">（本机还没有实例，请先下载或安装一个版本）</option>';
  targetSel.addEventListener('change', () => {
    state.versionId = targetSel.value;
    const picked = state.versions.find((v) => v.id === state.versionId);
    if (picked && picked.mc) {
      state.gameVersion = picked.mc;
      versionSel.value = picked.mc;
      if (!state.gameVersions.includes(picked.mc)) {
        versionSel.insertAdjacentHTML(
          'afterbegin',
          `<option value="${esc(picked.mc)}" selected>${esc(picked.mc)}</option>`,
        );
      }
    }
    if (picked && picked.loader) {
      state.loader = picked.loader;
      const loaderSel = $('#mpLoader', root);
      if (loaderSel) loaderSel.value = picked.loader;
    }
    refreshStats();
    loadSaves();
    search();
  });

  $('#mpLoader', root).addEventListener('change', (e) => {
    state.loader = e.target.value;
    search();
  });
  $('#mpLoader', root).value = state.loader || '';
  $('#mpSource', root).addEventListener('change', (e) => {
    state.source = e.target.value;
    // CurseForge 才有"世界/地图"这一类，切回 Modrinth 时自动退回模组
    if (state.source !== 'curseforge' && state.type === 'world') {
      state.type = 'mod';
      root.querySelectorAll('#mpTabs button').forEach((b) => b.classList.toggle('active', b.dataset.type === 'mod'));
    }
    syncControls();
    search();
  });
  $('#mpSource', root).value = state.source;
  $('#mpSort', root).addEventListener('change', (e) => {
    state.sort = e.target.value;
    search();
  });
  $('#mpSearch', root).addEventListener('input', (e) => {
    state.keyword = e.target.value.trim();
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => search(), 380);
  });
  $('#mpRefresh', root).addEventListener('click', () => {
    refreshStats();
    loadSaves();
    search();
  });
  $('#mpOpenDir', root).addEventListener('click', () => {
    const kindMap = { mod: 'mods', modpack: 'mods', shader: 'shaderpacks', resourcepack: 'resourcepacks', datapack: 'saves', world: 'saves' };
    call('content:open-dir', { kind: kindMap[state.type] || 'mods', versionId: state.versionId }).catch((err) =>
      toast(err.message, 'err'),
    );
  });
  $('#mpMore', root).addEventListener('click', () => {
    state.offset += 20;
    search(false);
  });

  $('#mpResults', root).addEventListener('click', (e) => {
    const btn = e.target.closest('[data-install]');
    if (!btn) return;
    const hit = state.hits.find((h) => h.id === btn.dataset.install);
    if (hit) installProject(hit);
  });

  syncControls();
  renderStats();
}

function syncControls() {
  const showLoader = state.type === 'mod' || state.type === 'modpack';
  const loaderEl = $('#mpLoader', root);
  if (loaderEl) loaderEl.style.display = showLoader ? '' : 'none';
  const targetRow = $('#mpTargetRow', root);
  if (targetRow) targetRow.style.display = state.type === 'modpack' ? 'none' : '';
  const worldTab = root.querySelector('#mpTabs button[data-type="world"]');
  if (worldTab) worldTab.style.display = state.source === 'curseforge' ? '' : 'none';
  const hint = $('#mpHint', root);
  if (hint) hint.textContent = hintFor(state.type);
}

function hintFor(type) {
  if (type === 'modpack') {
    return state.source === 'curseforge'
      ? 'CurseForge 的整合包是 manifest.json 格式，暂不能自动安装；切回 Modrinth 源可以一键装整合包。'
      : '整合包会安装为一个独立版本（版本隔离），装好后去「游戏版本」直接启动；Forge / NeoForge 整合包需要先自行装好对应加载器。上面的版本下拉用于挑整合包支持的游戏版本。';
  }
  if (type === 'mod') return '上面的「游戏版本」只用来筛选资源（可以挑还没装的新版本）；真正装到哪里看「安装到」后面的实例：独立 mods 的版本只影响自己，共用的版本会进游戏根目录 mods（所有版本都看得到）。';
  if (type === 'shader') return '光影包会装到所选实例的 shaderpacks 文件夹，装好后在游戏「选项 → 视频设置 → 光影」里选择。';
  if (type === 'resourcepack') return '资源包会装到所选实例的 resourcepacks 文件夹，在游戏「选项 → 资源包」里启用。';
  if (type === 'world') return '世界/地图会解压到所选实例的 saves 文件夹，进游戏「单人游戏」就能看到。来源为 CurseForge。';
  return '数据包会装到所选实例指定存档的 datapacks 文件夹，仅对该存档生效。';
}

/* --------------------------------- 数据 --------------------------------- */

async function refreshStats() {
  try {
    const [mods, packs, shaders, saves] = await Promise.all([
      call('content:list', { kind: 'mods', versionId: state.versionId }),
      call('content:list', { kind: 'resourcepacks', versionId: state.versionId }),
      call('content:list', { kind: 'shaderpacks', versionId: state.versionId }),
      call('content:list', { kind: 'saves', versionId: state.versionId }),
    ]);
    state.stats = {
      mods: mods.items.length,
      modsSize: mods.items.reduce((a, b) => a + b.size, 0),
      packs: packs.items.length,
      shaders: shaders.items.length,
      saves: saves.items.length,
    };
    state.modsDir = mods.dir;
    state.dirs = { mods: mods.dir, resourcepacks: packs.dir, shaderpacks: shaders.dir, saves: saves.dir };
    state.isolated = Boolean(mods.isolated);
    renderStats();
    renderTarget();
  } catch (_) {
    /* 忽略统计失败 */
  }
}

function renderTarget() {
  const box = $('#mpTarget', root);
  if (!box) return;
  if (!state.versionId) {
    box.textContent = '未选择实例：安装内容会放到游戏根目录';
    return;
  }
  const picked = state.versions.find((v) => v.id === state.versionId);
  const targetMc = picked ? picked.mc : '';
  const mismatch = targetMc && state.gameVersion && targetMc !== state.gameVersion;
  box.innerHTML = `→ <span class="selectable">${esc(state.modsDir || '-')}</span> · ${
    state.isolated ? '独立 mods（只给这个版本用）' : '模组和存档跟别的版本共用（所有版本都生效）'
  }${mismatch ? ` <span class="tag" style="color:#f0c37c;border-color:rgba(240,195,124,.3);background:rgba(240,195,124,.12)">注意：筛选的是 ${esc(state.gameVersion)}，该实例是 ${esc(targetMc)}</span>` : ''}`;
}

function renderStats() {
  const box = $('#mpStats', root);
  if (!box) return;
  const s = state.stats || { mods: 0, modsSize: 0, packs: 0, shaders: 0, saves: 0 };
  box.innerHTML = `
    <div class="stat-card"><div class="label">已装模组</div><div class="value">${s.mods}<small>个</small></div></div>
    <div class="stat-card"><div class="label">模组占用</div><div class="value" style="font-size:17px">${fmtBytes(s.modsSize)}</div></div>
    <div class="stat-card"><div class="label">资源包 / 光影</div><div class="value">${s.packs}<small>/ ${s.shaders}</small></div></div>
    <div class="stat-card"><div class="label">存档数量</div><div class="value">${s.saves}<small>个</small></div></div>
  `;
}

async function loadSaves() {
  try {
    const res = await call('content:list', { kind: 'saves', versionId: state.versionId });
    state.saves = res.items.map((i) => i.name);
  } catch (_) {
    state.saves = [];
  }
}

async function search(reset = true) {
  if (reset) state.offset = 0;
  state.loading = true;
  renderResults();
  try {
    const res = await call('hub:search', {
      query: state.keyword,
      type: state.type,
      loader: state.loader,
      gameVersion: state.gameVersion,
      offset: state.offset,
      limit: 20,
      sort: state.sort,
      source: state.source,
    });
    state.hits = reset ? res.hits : state.hits.concat(res.hits);
    state.total = res.total;
  } catch (err) {
    state.hits = [];
    state.total = 0;
    toast(`搜索失败：${err.message}`, 'err', 4000);
  }
  state.loading = false;
  renderResults();
}

/* -------------------------------- 结果渲染 ------------------------------- */

function fmtCount(n) {
  const value = Number(n) || 0;
  if (value >= 100000000) return `${(value / 100000000).toFixed(1)} 亿`;
  if (value >= 10000) return `${(value / 10000).toFixed(1)} 万`;
  return String(value);
}

function cardHtml(hit) {
  const installing = state.installing === hit.id;
  const tags = (hit.categories || [])
    .filter((c) => LOADER_LABEL[c])
    .slice(0, 2)
    .map((c) => `<span class="tag">${LOADER_LABEL[c]}</span>`)
    .join('');
  const iconInner = hit.icon
    ? `<img src="${esc(hit.icon)}" alt="" loading="lazy">`
    : icon('puzzle');
  return `<div class="res-card">
    <div class="ic" style="${hit.icon ? '' : 'display:grid;place-items:center;color:#f0b47c'}">${iconInner}</div>
    <div class="body">
      <div class="name nowrap" title="${esc(hit.title)}">${esc(hit.title)}</div>
      <div class="row" style="gap:6px">${tags}${hit.latestVersion ? `<span class="tag">${esc(String(hit.latestVersion).slice(0, 16))}</span>` : ''}</div>
      <div class="desc">${esc(hit.description || '暂无简介')}</div>
      <div class="foot">
        <span>${esc(hit.author || '未知作者')}</span><span>·</span><span>${fmtCount(hit.downloads)} 次下载</span>
        <div class="grow"></div>
        <button class="btn sm ${installing ? 'ghost' : 'primary'}" data-install="${esc(hit.id)}" ${installing ? 'disabled' : ''}>
          ${installing ? `安装中 ${esc(state.progress)}` : '安装'}
        </button>
      </div>
    </div>
  </div>`;
}

function renderResults() {
  const box = $('#mpResults', root);
  if (!box) return;
  const count = $('#mpCount', root);
  if (count) count.textContent = state.loading ? '正在获取…' : `共 ${state.total} 个结果`;
  const more = $('#mpMore', root);
  if (more) more.style.display = state.hits.length && state.hits.length < state.total ? '' : 'none';

  if (state.loading && !state.hits.length) {
    box.innerHTML = `<div class="empty">${icon('refresh')}<div>正在从 Modrinth 获取资源…</div></div>`;
    return;
  }
  if (!state.hits.length) {
    box.innerHTML = `<div class="empty">${icon('search')}<div>没有找到资源，换个关键词或筛选条件试试</div></div>`;
    return;
  }
  box.innerHTML = state.hits.map(cardHtml).join('');
}

function paintInstallButton() {
  if (!state.installing) return;
  const btn = root.querySelector(`[data-install="${state.installing}"]`);
  if (btn) btn.textContent = `安装中 ${state.progress}`;
}

/* --------------------------------- 安装 --------------------------------- */

async function installProject(hit) {
  if (state.installing) {
    toast('还有安装任务在进行中', 'info');
    return;
  }
  if (state.type === 'modpack') return installModpack(hit);
  if (state.type === 'datapack') return installDatapack(hit);
  // 装之前先把"装到哪个实例、落到哪个文件夹、共用还是独立"摆清楚
  const dir = (state.dirs && state.dirs[kindFor(state.type)]) || state.modsDir || '';
  const picked = state.versions.find((v) => v.id === state.versionId);
  const count =
    state.type === 'shader'
      ? state.stats && state.stats.shaders
      : state.type === 'resourcepack'
        ? state.stats && state.stats.packs
        : state.type === 'world' || state.type === 'datapack'
          ? state.stats && state.stats.saves
          : state.stats && state.stats.mods;
  const ok = await new Promise((resolve) => {
    openModal({
      title: '确认安装',
      body: `<div class="col" style="gap:2px">
        <div class="kv"><span>项目</span><span>${esc(hit.title || hit.name || hit.id)}</span></div>
        <div class="kv"><span>目标实例</span><span>${esc(state.versionId || '（未选择）')}${picked && picked.mc ? ` · MC ${esc(picked.mc)}` : ''}</span></div>
        <div class="kv"><span>落点文件夹</span><span class="mono selectable">${esc(dir || '未确定')}</span></div>
        <div class="kv"><span>是否影响其他版本</span><span>${state.isolated ? '不影响：这个实例有独立 mods 和存档' : '会影响：模组放在游戏根目录，所有版本共用'}</span></div>
        <div class="kv"><span>装完后的数量</span><span>大约 ${Number(count) || 0} → ${(Number(count) || 0) + 1} 个</span></div>
      </div>`,
      footer: `<button class="btn ghost" data-cancel>取消</button><button class="btn primary" data-ok>${icon('download')}开始安装</button>`,
      onMount(el, close) {
        el.querySelector('[data-cancel]').addEventListener('click', () => {
          close();
          resolve(false);
        });
        el.querySelector('[data-ok]').addEventListener('click', () => {
          close();
          resolve(true);
        });
      },
    });
  });
  if (!ok) return;
  await runInstall(hit, {});
}

function kindFor(type) {
  if (type === 'shader') return 'shaderpacks';
  if (type === 'resourcepack') return 'resourcepacks';
  if (type === 'datapack' || type === 'world') return 'saves';
  return 'mods';
}

async function runInstall(hit, extra) {
  state.installing = hit.id;
  state.progress = '0%';
  renderResults();
  try {
    const result = await call('hub:install', {
      projectId: hit.id,
      type: state.type,
      loader: state.loader,
      gameVersion: state.gameVersion,
      versionId: state.versionId,
      source: state.source,
      ...extra,
    });
    // 安装完立刻回读目标目录，给一句"我看到了 N 个模组"的确认，而不是让人自己去数
    const kindMap = { mod: 'mods', shader: 'shaderpacks', resourcepack: 'resourcepacks', world: 'saves' };
    const kind = kindMap[state.type] || 'mods';
    if (state.type === 'world') {
      toast(`地图已安装：${result.filename}`, 'ok', 4200);
      if (result.dir) toast(`位置：${result.dir}`, 'info', 4200);
      await refreshStats();
      return;
    }
    let count = 0;
    let dir = result.dir || '';
    try {
      const info = await call('content:count', { kind, versionId: state.versionId });
      count = info.count;
      dir = info.dir || dir;
    } catch (_) {
      /* 数不出来就只提示安装成功 */
    }
    const label = kind === 'mods' ? '模组' : kind === 'shaderpacks' ? '光影' : '资源包';
    toast(`已安装 ${result.filename}：这个${label}目录现在有 ${count} 个${label}`, 'ok', 4200);
    if (dir) toast(`位置：${dir}`, 'info', 4200);
  } catch (err) {
    toast(err.message, 'err', 4600);
  } finally {
    state.installing = null;
    state.progress = '';
    renderResults();
    refreshStats();
  }
}

async function installModpack(hit) {
  state.installing = hit.id;
  state.progress = '0%';
  renderResults();
  toast('开始下载整合包，安装完成后会出现在「游戏版本」列表', 'info', 3200);
  try {
    const result = await call('hub:modpack', { projectId: hit.id, gameVersion: state.gameVersion, source: state.source });
    state.installing = null;
    renderResults();
    const note = result.note ? `<p class="text-xs muted" style="margin-top:12px;line-height:1.8">${esc(result.note)}</p>` : '';
    openModal({
      title: '整合包已安装',
      body: `<div class="kv"><span>版本名称</span><span>${esc(result.id)}</span></div>
        <div class="kv"><span>Minecraft</span><span>${esc(result.mcVersion)}</span></div>
        <div class="kv"><span>加载器</span><span>${esc(result.loader)}</span></div>
        <div class="kv"><span>依赖文件</span><span>${result.files - result.failed} / ${result.files}</span></div>
        <div class="kv"><span>安装位置</span><span class="mono">${esc(result.dir)}</span></div>
        ${note}`,
      footer: `<button class="btn ghost" data-close>留在这里</button><button class="btn primary" data-go>去游戏版本</button>`,
      onMount(el, close) {
        el.querySelector('[data-go]').addEventListener('click', () => {
          close();
          ctxRef.navigate('versions');
        });
      },
    });
  } catch (err) {
    toast(err.message, 'err', 5200);
    state.installing = null;
    renderResults();
  }
}

function installDatapack(hit) {
  if (!state.saves.length) {
    toast('还没有存档，先进游戏创建存档再来装数据包', 'err', 4000);
    return;
  }
  openModal({
    title: '选择要安装数据包的存档',
    body: `<div class="list" style="margin-top:0">${state.saves
      .map(
        (name) => `<div class="list-row" data-save="${esc(name)}">
          <div class="badge">${icon('archive')}</div>
          <div class="info"><div class="title">${esc(name)}</div><div class="sub">装到 saves/${esc(name)}/datapacks</div></div>
          <div class="actions"><button class="btn sm" data-pick>选择</button></div>
        </div>`,
      )
      .join('')}</div>`,
    footer: `<button class="btn ghost" data-close>取消</button>`,
    onMount(el, close) {
      el.querySelectorAll('[data-save]').forEach((row) => {
        row.addEventListener('click', () => {
          close();
          runInstall(hit, { saveName: row.dataset.save });
        });
      });
    },
  });
}
