import { call } from './api.js';
import { $, icon, esc, toast, openModal, copyText } from './ui.js';

// 账户弹窗：离线登录 / 微软正版（设备码 OAuth）
export async function openAccountDialog({ onChanged } = {}) {
  let status = await call('auth:status');
  let tab = status.type === 'msa' ? 'msa' : 'offline';
  let timer = null;
  let device = null;

  const accountLine = () => {
    const isMsa = status.type === 'msa';
    const left = status.expiresAt ? Math.max(0, Math.round((status.expiresAt - Date.now()) / 60000)) : 0;
    return `<div class="list-row" style="padding:10px 12px;cursor:default">
      <div class="badge" style="color:${isMsa ? 'var(--green)' : 'var(--text-dim)'}">${icon(isMsa ? 'shield' : 'user')}</div>
      <div class="info">
        <div class="title">${esc(status.name)}${isMsa ? '<span class="dim">正版账户</span>' : '<span class="dim">离线账户</span>'}</div>
        <div class="sub">
          <span>${isMsa ? esc(status.uuid || '') : '离线 UUID 启动时自动生成'}</span>
          ${isMsa ? `<span>令牌剩余 ${left} 分钟</span>` : ''}
        </div>
      </div>
      ${isMsa ? `<button class="btn sm ghost" data-refresh>${icon('refresh')}刷新</button>
                 <button class="btn sm ghost" data-logout>${icon('close')}退出</button>` : ''}
    </div>`;
  };

  const rememberRow = () => `
    <label class="remember-row">
      <input type="checkbox" id="msaRemember" ${status.remember !== false ? 'checked' : ''} />
      <span>记住此账号（下次启动自动登录，不用再输设备代码）</span>
    </label>`;

  const msaPane = () => `
    <div class="col" style="gap:12px">
      ${accountLine()}
      ${rememberRow()}
      <div id="msaBox">
        ${
          status.type === 'msa'
            ? ''
            : `<button class="btn primary" id="msaStart">${icon('shield')}使用微软账号登录</button>`
        }
        <p class="text-xs muted" style="margin-top:10px;line-height:1.8">
          点击后会生成一个设备代码，在浏览器中打开微软登录页并输入代码即可完成正版登录，<br>
          登录状态会保存在本机，下次启动自动复用，直到你主动退出。
        </p>
      </div>
    </div>`;

  const offlinePane = () => `
    <div class="col" style="gap:12px">
      <div class="field">
        <label>游戏内昵称</label>
        <input class="input" id="offName" value="${esc(status.name)}" placeholder="Steve" maxlength="16" />
      </div>
      <button class="btn primary" id="offSave">${icon('check')}使用离线账户</button>
      <p class="text-xs muted" style="line-height:1.8">离线账户只能进入离线服务器，无法进入正版验证服务器、也不会显示正版皮肤。</p>
    </div>`;

  const { el, close } = openModal({
    title: '账户与登录',
    body: `<div class="col" style="gap:14px">
      <div class="tabs" id="accTabs">
        <button data-tab="offline">离线登录</button>
        <button data-tab="msa">微软正版</button>
      </div>
      <div data-pane="offline" style="display:none">${offlinePane()}</div>
      <div data-pane="msa" style="display:none">${msaPane()}</div>
    </div>`,
    footer: `<button class="btn ghost" data-close>关闭</button>`,
    onMount(root) {
      const showTab = (name) => {
        tab = name;
        root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
        root.querySelectorAll('[data-pane]').forEach((p) => {
          p.style.display = p.dataset.pane === name ? 'block' : 'none';
        });
      };
      showTab(tab);
      root.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
      bindOffline(root);
      bindMsa(root);
    },
  });

  function stopPolling() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  function bindOffline(root) {
    root.querySelector('#offSave').addEventListener('click', async () => {
      const name = root.querySelector('#offName').value.trim() || 'Steve';
      status = await call('auth:offline', { name });
      toast(`已切换为离线账户：${status.name}`, 'ok');
      if (onChanged) onChanged(status);
      close();
    });
  }

  function bindMsa(root) {
    const refreshBtn = root.querySelector('[data-refresh]');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', async () => {
        try {
          status = await call('auth:refresh');
          toast('正版账户信息已刷新', 'ok');
          if (onChanged) onChanged(status);
          close();
        } catch (err) {
          toast(err.message, 'err', 4000);
        }
      });
    }
    const logoutBtn = root.querySelector('[data-logout]');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', async () => {
        status = await call('auth:logout');
        toast('已退出正版账号', 'ok');
        if (onChanged) onChanged(status);
        close();
      });
    }
    const remember = root.querySelector('#msaRemember');
    if (remember) {
      remember.addEventListener('change', async () => {
        status = await call('auth:remember', { remember: remember.checked });
        if (!remember.checked) {
          toast('已关闭记住账号，退出前会清空登录信息', 'info', 3200);
          if (onChanged) onChanged(status);
          close();
        } else {
          toast('已开启：下次启动自动登录', 'ok');
        }
      });
    }

    const startBtn = root.querySelector('#msaStart');
    if (!startBtn) return;
    startBtn.addEventListener('click', async () => {
      startBtn.disabled = true;
      try {
        device = await call('auth:device-start');
      } catch (err) {
        startBtn.disabled = false;
        toast(err.message, 'err', 4000);
        return;
      }
      const box = root.querySelector('#msaBox');
      box.innerHTML = `
        <div class="panel" style="padding:16px">
          <div class="text-xs muted">在浏览器打开下面的网址，输入设备代码</div>
          <div style="font-size:26px;letter-spacing:6px;font-weight:700;margin:10px 0 4px;color:#fff" class="selectable">${esc(device.userCode)}</div>
          <div class="text-xs muted selectable">${esc(device.verificationUri)}</div>
          <div class="row" style="gap:8px;margin-top:14px">
            <button class="btn primary" id="msaOpen">${icon('external')}打开登录页</button>
            <button class="btn ghost" id="msaCopy">${icon('copy')}复制代码</button>
          </div>
          <div class="text-xs muted" id="msaState" style="margin-top:12px">等待授权…</div>
        </div>`;
      let interval = Math.max(3, device.interval || 5) * 1000;
      const stateEl = root.querySelector('#msaState');
      const openBtn = root.querySelector('#msaOpen');
      openBtn.addEventListener('click', () => call('app:open-external', { url: device.verificationUri }));
      root.querySelector('#msaCopy').addEventListener('click', () => copyText(device.userCode));
      call('app:open-external', { url: device.verificationUri });

      const deadline = Date.now() + (device.expiresIn || 900) * 1000;
      let stopped = false;
      stopPolling();
      const tick = async () => {
        if (stopped) return;
        if (Date.now() > deadline) {
          stateEl.textContent = '设备代码已过期，请重新获取';
          return;
        }
        try {
          const res = await call('auth:device-poll', { deviceCode: device.deviceCode });
          if (stopped) return;
          if (res.pending) {
            if (res.interval) interval = Math.max(3, res.interval) * 1000;
            stateEl.textContent = `等待你在浏览器中完成登录…（剩余 ${Math.max(0, Math.round((deadline - Date.now()) / 1000))}s）`;
            timer = setTimeout(tick, interval);
            return;
          }
          stopped = true;
          status = res.account;
          toast(`正版登录成功：${status.name}`, 'ok', 3200);
          if (onChanged) onChanged(status);
          close();
        } catch (err) {
          stopped = true;
          stateEl.textContent = err.message;
          toast(err.message, 'err', 4200);
        }
      };
      timer = setTimeout(tick, interval);
      stopPolling = () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        timer = null;
      };
    });
  }

  const onKey = (e) => {
    if (e.key === 'Escape') stopPolling();
  };
  document.addEventListener('keydown', onKey, { once: true });

  return { el, close: () => { stopPolling(); close(); } };
}
