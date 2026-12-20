import { call } from '../api.js';
import { $, icon, esc, toast, openModal, confirmDialog, copyText } from '../ui.js';

export async function mount(container, ctx) {
  let servers = [];
  let ips = [];

  async function load() {
    servers = await call('servers:list');
    const info = await call('app:info');
    ips = info.ips || [];
    render();
  }

  function render() {
    container.innerHTML = `
      <div class="page-head">
        <div class="head-row">
          <div class="grow">
            <h1>服务器</h1>
            <p class="page-sub">管理多人游戏服务器列表（写入 servers.dat），也可以把一个局域网房间地址加进来。</p>
          </div>
          <div class="row" style="gap:8px;padding-top:6px">
            <button class="btn primary" id="sAdd">${icon('plus')}添加服务器</button>
            <button class="btn ghost" id="sRefresh">${icon('refresh')}</button>
          </div>
        </div>
      </div>

      <div class="list">
        ${
          servers.length
            ? servers
                .map(
                  (s, index) => `<div class="list-row">
                    <div class="badge">${icon('server')}</div>
                    <div class="info">
                      <div class="title">${esc(s.name)}</div>
                      <div class="sub"><span class="mono selectable">${esc(s.ip)}</span>${s.acceptTextures ? '<span>接受材质</span>' : ''}</div>
                    </div>
                    <div class="actions">
                      <button class="btn sm" data-copy="${esc(s.ip)}">${icon('copy')}复制地址</button>
                      <button class="btn sm" data-edit="${index}">编辑</button>
                      <button class="btn sm ghost" data-del="${index}">${icon('trash')}</button>
                    </div>
                  </div>`,
                )
                .join('')
            : `<div class="empty">${icon('server')}<div>服务器列表是空的，添加一个服务器或者去联机页创建房间</div><button class="btn sm" data-goto-linkup>去联机</button></div>`
        }
      </div>

      <div class="panel mt-20">
        <div class="panel-head"><h3>本机网络</h3></div>
        <div class="pad">
          <div class="kv"><span>局域网地址</span><span class="selectable">${esc(ips.map((i) => `${i.address} (${i.iface})`).join('、') || '未连接网络')}</span></div>
          <div class="kv"><span>游戏默认端口</span><span>25565（对局域网开放后聊天栏会显示实际端口）</span></div>
          <div class="kv"><span>列表文件</span><span class="selectable">${esc((ctx.appInfo && ctx.appInfo.gameDir) || '')}\\servers.dat</span></div>
          <div class="text-xs muted mt-14">提示：在多人游戏里添加服务器时，地址填写 <span class="mono">IP:端口</span>，局域网联机不需要公网 IP。</div>
        </div>
      </div>`;

    $('#sAdd', container).addEventListener('click', () => editDialog(-1));
    $('#sRefresh', container).addEventListener('click', load);
    const goto = container.querySelector('[data-goto-linkup]');
    if (goto) goto.addEventListener('click', () => ctx.navigate('linkup'));
    container.querySelectorAll('[data-copy]').forEach((btn) => {
      btn.addEventListener('click', () => copyText(btn.dataset.copy));
    });
    container.querySelectorAll('[data-edit]').forEach((btn) => {
      btn.addEventListener('click', () => editDialog(Number(btn.dataset.edit)));
    });
    container.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const index = Number(btn.dataset.del);
        const yes = await confirmDialog({ title: '删除服务器', message: `确定删除「${servers[index].name}」吗？`, confirmText: '删除', danger: true });
        if (!yes) return;
        servers.splice(index, 1);
        await call('servers:save', { servers });
        toast('已删除', 'ok');
        load();
      });
    });
  }

  function editDialog(index) {
    const current = index >= 0 ? servers[index] : { name: '', ip: '', acceptTextures: true };
    openModal({
      title: index >= 0 ? '编辑服务器' : '添加服务器',
      body: `<div style="display:flex;flex-direction:column;gap:12px">
        <div class="field"><label>名称</label><input class="input" id="sName" value="${esc(current.name)}" placeholder="我的服务器"></div>
        <div class="field"><label>地址</label><input class="input" id="sIp" value="${esc(current.ip)}" placeholder="192.168.1.10:25565 或 example.com"></div>
        <div class="row" style="font-size:12px;color:var(--text-dim)">
          <span class="grow">接受服务器资源包</span>
          <button class="switch ${current.acceptTextures ? 'on' : ''}" id="sTex"></button>
        </div>
      </div>`,
      footer: `<button class="btn ghost" data-cancel>取消</button><button class="btn primary" data-save>保存</button>`,
      onMount(el, close) {
        let accept = Boolean(current.acceptTextures);
        el.querySelector('#sTex').addEventListener('click', (e) => {
          accept = !accept;
          e.currentTarget.classList.toggle('on', accept);
        });
        el.querySelector('[data-cancel]').addEventListener('click', close);
        el.querySelector('[data-save]').addEventListener('click', async () => {
          const name = el.querySelector('#sName').value.trim() || '未命名服务器';
          const ip = el.querySelector('#sIp').value.trim();
          if (!ip) return toast('请填写服务器地址', 'warn');
          const entry = { name, ip, icon: current.icon || '', acceptTextures: accept };
          if (index >= 0) servers[index] = entry;
          else servers.push(entry);
          await call('servers:save', { servers });
          close();
          toast('已保存服务器列表', 'ok');
          load();
        });
      },
    });
  }

  await load();
  return { onEvent() {} };
}
