import { call, onEvent } from './api.js';
import { esc, toast, openModal } from './ui.js';

// 启动过程固定分五步：每一步都有真实阶段事件驱动，玩家能看出"卡在哪一步"
const STEPS = [
  { id: 'check', label: '检查版本文件与 Java 环境' },
  { id: 'java', label: '准备 Java 运行环境' },
  { id: 'mods', label: '读取整合包与模组' },
  { id: 'spawn', label: '启动游戏进程' },
  { id: 'boot', label: '等待游戏窗口（首次启动黑屏属于正常）' },
];

/* --------------------------- 运行中的悬浮卡片 --------------------------- */

let runningCard = null;
let runningTimer = null;
let currentVersionId = '';
// 运行卡片上"一直在变"的那行：阶段文案 + 已等待秒数，黑屏五十秒也不会一动不动
const cardState = { stage: '', since: 0, ready: false, info: '' };

function fmtElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function renderCardSub() {
  if (!runningCard || !runningCard.isConnected) return;
  const sub = runningCard.querySelector('#rcSub');
  if (!sub) return;
  if (cardState.ready && !cardState.stage) {
    sub.innerHTML = `已进入游戏 · ${esc(cardState.info)}`;
    return;
  }
  const seconds = Math.max(0, Math.floor((Date.now() - cardState.since) / 1000));
  const stage = cardState.stage || '正在启动游戏（黑屏属于正常）';
  sub.innerHTML = `${esc(stage)} · 已等待 ${seconds} 秒`;
}

export function clearRunningCard() {
  if (runningTimer) clearInterval(runningTimer);
  runningTimer = null;
  if (runningCard) {
    runningCard.remove();
    runningCard = null;
  }
}

// 游戏起来之后启动器不再是"没变化"：右下角常驻运行卡片，能看时长、日志，也能直接停
// 运行中卡片上的状态行：进存档进度也显示在这里，玩家不用盯着黑屏猜
export function updateRunningCard({ text, progress } = {}) {
  if (!runningCard || !runningCard.isConnected) return;
  if (text) cardState.stage = text;
  if (progress != null) {
    let bar = runningCard.querySelector('.rc-progress');
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'rc-progress';
      bar.innerHTML = '<i></i>';
      const sub = runningCard.querySelector('#rcSub');
      if (sub && sub.parentNode) sub.parentNode.insertBefore(bar, sub.nextSibling);
    }
    const fill = bar.querySelector('i');
    if (fill) fill.style.width = `${Math.max(0, Math.min(100, Number(progress) || 0))}%`;
  }
  renderCardSub();
}

export function showRunningCard({ versionId, startedAt, modCount, memory, pid, ready }) {
  clearRunningCard();
  currentVersionId = versionId;
  const since = startedAt || Date.now();
  cardState.since = since;
  cardState.ready = Boolean(ready);
  cardState.stage = ready ? '' : '正在启动游戏（黑屏属于正常）';
  const card = document.createElement('div');
  card.className = 'run-card';
  const infoLine = `${modCount != null ? `${modCount} 个模组` : '模组数量未知'}${memory ? ` · 内存 ${memory.min}–${memory.max} MB` : ''}${pid ? ` · PID ${pid}` : ''}`;
  card.dataset.info = infoLine;
  cardState.info = infoLine;
  card.innerHTML = `
    <div class="rc-head">
      <span class="rc-dot"></span>
      <b>${esc(versionId)}</b>
      <span class="rc-time" id="rcTime">00:00</span>
    </div>
    <div class="rc-sub" id="rcSub"></div>
    <div class="rc-actions">
      <button class="btn sm" data-rc-log>查看日志</button>
      <button class="btn sm danger" data-rc-stop>停止游戏</button>
      <button class="btn sm ghost" data-rc-hide>收起</button>
    </div>`;
  document.body.appendChild(card);
  runningCard = card;
  renderCardSub();

  const timeEl = card.querySelector('#rcTime');
  const tick = () => {
    if (timeEl) timeEl.textContent = fmtElapsed(Date.now() - since);
    renderCardSub();
  };
  tick();
  runningTimer = setInterval(tick, 1000);

  card.querySelector('[data-rc-log]').addEventListener('click', () => {
    call('logs:open').catch((err) => toast(err.message, 'err'));
  });
  card.querySelector('[data-rc-stop]').addEventListener('click', async () => {
    const stopped = await call('versions:stop', { id: versionId });
    clearRunningCard();
    toast(stopped ? `已结束 ${versionId} 的进程` : '该版本已经不在运行了', stopped ? 'ok' : 'info');
  });
  card.querySelector('[data-rc-hide]').addEventListener('click', () => clearRunningCard());
}

// 重开启动器 / 切页后恢复运行状态
export async function restoreRunningCard() {
  try {
    const res = await call('processes:list');
    const list = (res && res.running) || [];
    if (list.length) {
      const first = list[0];
      showRunningCard({ versionId: first.versionId || first.id, startedAt: first.startedAt, pid: first.pid, ready: true });
      return;
    }
    // 启动器重启后，游戏可能还在后台跑（不是当前进程启动的）：这里也要提示，否则首页显示"未运行"
    const external = (res && res.external) || [];
    if (external.length) showExternalCard(external);
  } catch (_) {
    /* 没运行就什么都不做 */
  }
}

function showExternalCard(list) {
  clearRunningCard();
  const first = list[0];
  const card = document.createElement('div');
  card.className = 'run-card';
  card.innerHTML = `
    <div class="rc-head">
      <span class="rc-dot warn"></span>
      <b>${esc(first.versionId || '游戏')} 还在后台跑</b>
    </div>
    <div class="rc-sub">PID ${esc(first.pid)} · 不是当前启动器启动的<br>现在启动会双开，存档会被锁定</div>
    <div class="rc-actions">
      <button class="btn sm" data-rc-detail>怎么处理</button>
      <button class="btn sm danger" data-rc-kill>结束进程</button>
    </div>`;
  document.body.appendChild(card);
  runningCard = card;
  card.querySelector('[data-rc-detail]').addEventListener('click', () => showExternalConflict(''));
  card.querySelector('[data-rc-kill]').addEventListener('click', async () => {
    const res = await call('processes:kill', { pid: Number(first.pid) }).catch(() => null);
    clearRunningCard();
    toast(res && res.killed ? '已结束后台游戏进程，等 5–10 秒再启动' : '进程可能已经退出', res && res.killed ? 'ok' : 'info', 4200);
  });
}

// 游戏退出（正常关闭或崩溃）时把卡片收掉；加载完成时把卡片状态改成"已进入游戏"
onEvent((event) => {
  if (!event) return;
  if (event.type === 'launch-exit') {
    if (!event.versionId || event.versionId === currentVersionId || !currentVersionId) clearRunningCard();
    return;
  }
  if (event.type === 'launch-ready' && runningCard) {
    cardState.ready = true;
    cardState.stage = '';
    renderCardSub();
  }
});

/* ------------------------------ 启动前确认 ------------------------------ */

// 外部已经在跑的游戏：给玩家看得懂的处理办法，而不是一句"已经在运行"
export async function showExternalConflict(fallbackMessage) {
  let list = [];
  try {
    const res = await call('processes:list');
    list = (res && res.external) || [];
  } catch (_) {
    list = [];
  }
  const rows = list.length
    ? list
        .map(
          (p) => `<div class="list-row" style="padding:10px 12px">
            <div class="badge">${esc((p.versionId || 'MC').slice(0, 2))}</div>
            <div class="info">
              <div class="title">${esc(p.versionId || '未知版本')} · PID ${esc(p.pid)}</div>
              <div class="sub"><span>${esc(p.gameDir || '')}</span></div>
            </div>
            <div class="actions"><button class="btn sm danger" data-kill="${esc(p.pid)}">结束进程</button></div>
          </div>`,
        )
        .join('')
    : '';
  openModal({
    title: '已经有一个游戏在后台跑',
    body: `<div class="col" style="gap:10px">
      <p class="text-xs muted" style="margin:0;line-height:1.9">
        ${esc(fallbackMessage || '')}
      </p>
      <p class="text-xs muted" style="margin:0;line-height:1.9">
        存档目录里有一个 <span class="mono">session.lock</span>，它被这个进程占着，所以第二个游戏进存档会提示「被另一个正在运行的实例锁定」。
        先关掉那个游戏窗口是最安全的做法；窗口已经找不到、或者进程是上次强退留下的，可以点下面的「结束进程」，等 5–10 秒再启动，存档不会被写坏。
      </p>
      ${rows ? `<div class="list" style="margin-top:2px">${rows}</div>` : ''}
    </div>`,
    footer: `<button class="btn ghost" data-close>知道了</button>
      <button class="btn" id="ecTaskmgr">打开任务管理器</button>`,
    onMount(el, close) {
      el.querySelectorAll('[data-kill]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          btn.textContent = '结束中…';
          const res = await call('processes:kill', { pid: Number(btn.dataset.kill) }).catch(() => null);
          toast(res && res.killed ? '已结束该进程，等 5–10 秒再启动' : '进程可能已经退出', res && res.killed ? 'ok' : 'info', 4200);
          close();
        });
      });
      el.querySelector('#ecTaskmgr').addEventListener('click', () => call('app:open-external', { url: 'taskmgr' }).catch(() => {}));
    },
  });
}

async function askLaunch({ version, modCount, memory, gameDir }) {
  return new Promise((resolve) => {
    openModal({
      title: '确认启动',
      body: `<div class="col" style="gap:6px">
        <div class="kv"><span>版本</span><span>${esc(version.id)}</span></div>
        <div class="kv"><span>加载器</span><span>${esc(version.loader.label)}</span></div>
        <div class="kv"><span>模组</span><span>${modCount} 个${modCount ? '' : '（这个版本确实没有模组）'}</span></div>
        <div class="kv"><span>模组目录</span><span class="mono" style="font-size:11px">${esc(version.modsDir || '')}</span></div>
        <div class="kv"><span>游戏目录</span><span class="mono" style="font-size:11px">${esc(gameDir || '')}</span></div>
        <div class="kv"><span>内存</span><span>${memory.min} – ${memory.max} MB</span></div>
        <label class="row" style="gap:8px;margin-top:8px;font-size:12px;color:var(--text-mute)">
          <input type="checkbox" id="lcSkip"> 以后不再询问
        </label>
      </div>`,
      footer: `<button class="btn ghost" data-cancel>取消</button><button class="btn primary" data-ok>开始启动</button>`,
      onMount(el, close) {
        const skip = el.querySelector('#lcSkip');
        el.querySelector('[data-cancel]').addEventListener('click', () => {
          close();
          resolve(false);
        });
        el.querySelector('[data-ok]').addEventListener('click', async () => {
          const noMore = skip && skip.checked;
          close();
          if (noMore) await call('settings:patch', { launchConfirm: false }).catch(() => {});
          resolve(true);
        });
      },
    });
  });
}

/* ------------------------------- 启动流程 ------------------------------- */

export async function launchWithAnimation(version, { accountName } = {}) {
  // 启动前先把焦点从输入框里放掉：输入法不会跟着窗口切过去，键盘也不会被吸住
  if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
  const settings = await call('settings:get');
  const memory = settings.memory || { min: 1024, max: 4096 };
  let modCount = version.modCount;
  if (modCount == null) {
    try {
      modCount = (await call('content:count', { kind: 'mods', versionId: version.id })).count;
    } catch (_) {
      modCount = 0;
    }
  }

  if (settings.launchConfirm !== false) {
    const go = await askLaunch({ version, modCount, memory, gameDir: settings.gameDir });
    if (!go) return { ok: false, canceled: true };
  }

  if (settings.launchAnimation === false) {
    try {
      const res = await call('versions:launch', { id: version.id });
      toast(`${version.id} 已启动（${modCount} 个模组）`, 'ok', 2800);
      showRunningCard({ versionId: version.id, startedAt: Date.now(), modCount: res.modCount, memory: res.memory, pid: res.pid });
      return { ok: true, ...res };
    } catch (err) {
      if (/后台运行|已经在运行/.test(err.message)) showExternalConflict(err.message);
      toast(`启动失败：${err.message}`, 'err', 5200);
      return { ok: false, error: err.message };
    }
  }

  const overlay = document.createElement('div');
  overlay.className = 'launch-overlay';
  overlay.innerHTML = `
    <div class="launch-card">
      <div class="lc-head">
        <img class="lc-cube" src="../assets/icon.png" alt="" draggable="false" />
        <div>
          <h3>正在启动 ${esc(version.id)}</h3>
          <div class="lc-sub">玩家 ${esc(accountName || 'Steve')} · ${modCount} 个模组 · ${settings.memoryAuto ? '自动分配内存' : `内存 ${memory.max} MB`}</div>
        </div>
      </div>
      <div class="lc-steps" id="lcSteps">
        ${STEPS.map(
          (step, index) => `<div class="lc-step" data-step="${step.id}">
            <span class="tick">${index + 1}</span><span>${esc(step.label)}</span>
            <span class="lc-detail" data-detail="${step.id}"></span>
          </div>`,
        ).join('')}
      </div>
      <div class="console log-box" id="launchLog" style="height:104px;margin-top:14px"></div>
      <div style="margin-top:14px" class="progress"><i id="launchBar" style="width:6%"></i></div>
      <div class="row" style="gap:8px;margin-top:14px">
        <span class="text-xs muted" id="lcHint" style="flex:1">启动需要一点时间，游戏窗口出现后即可开始玩</span>
        <button class="btn sm ghost" id="lcMinimize" style="display:none">收起</button>
        <button class="btn sm ghost" id="lcCancel">取消启动</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  const bar = overlay.querySelector('#launchBar');
  const logBox = overlay.querySelector('#launchLog');
  const hint = overlay.querySelector('#lcHint');
  const minimizeBtn = overlay.querySelector('#lcMinimize');
  let progress = 6;
  const barTimer = setInterval(() => {
    progress = Math.min(88, progress + 3);
    bar.style.width = `${progress}%`;
  }, 260);

  const closeOverlay = () => {
    off();
    overlay.style.transition = 'opacity .35s ease';
    overlay.style.opacity = '0';
    setTimeout(() => overlay.remove(), 380);
  };

  const appendLog = (text, cls) => {
    const line = document.createElement('div');
    if (cls) line.className = cls;
    line.textContent = text;
    logBox.appendChild(line);
    logBox.scrollTop = logBox.scrollHeight;
    while (logBox.childElementCount > 120) logBox.removeChild(logBox.firstChild);
  };

  const markStep = (stageId, detail) => {
    const step = overlay.querySelector(`[data-step="${stageId}"]`);
    if (!step) return;
    step.classList.add('active');
    const detailEl = step.querySelector(`[data-detail="${stageId}"]`);
    if (detailEl && detail) detailEl.textContent = detail;
    // 之前的步骤都标成完成
    let passed = true;
    overlay.querySelectorAll('.lc-step').forEach((node) => {
      if (node === step) passed = false;
      else if (passed) {
        node.classList.remove('active');
        node.classList.add('done');
        node.querySelector('.tick').textContent = '✓';
      }
    });
    const order = STEPS.findIndex((s) => s.id === stageId);
    if (order >= 0) bar.style.width = `${Math.max(progress, 12 + order * 18)}%`;
  };

  const off = onEvent((event) => {
    if (!event || event.versionId !== version.id) return;
    if (event.type === 'launch-stage') {
      markStep(event.stage, event.detail || '');
      if (event.stage === 'mods' && event.text) hint.textContent = event.text;
      return;
    }
    if (event.type === 'launch-ready') {
      markStep('boot', '已进入游戏');
      hint.textContent = '游戏已经进到主界面了';
      bar.style.width = '100%';
      setTimeout(closeOverlay, 900);
      return;
    }
    if (event.type === 'launch-exit') {
      if (overlay.parentNode) closeOverlay();
      return;
    }
    if (event.type === 'launch-log') {
      appendLog(String(event.line || '').trim(), event.stream === 'stderr' ? 'l-err' : '');
    }
  });

  const cancelBtn = overlay.querySelector('#lcCancel');
  let launching = true;
  cancelBtn.addEventListener('click', async () => {
    cancelBtn.disabled = true;
    cancelBtn.textContent = '正在取消…';
    await call('versions:stop', { id: version.id }).catch(() => {});
    if (!launching) return;
    clearInterval(barTimer);
    off();
    overlay.remove();
    toast('已取消启动', 'info', 2400);
  });
  minimizeBtn.addEventListener('click', () => {
    // 收到右下角继续跑，游戏窗口照样会出来
    closeOverlay();
  });

  try {
    const result = await call('versions:launch', { id: version.id });
    launching = false;
    clearInterval(barTimer);
    bar.style.width = '94%';
    markStep('boot', '正在加载游戏内容');
    hint.textContent = result.quickPlay
      ? `游戏正在启动，直接进入上次的存档「${result.quickPlay}」`
      : '游戏正在加载，黑屏属于正常，通常 10–30 秒';
    cancelBtn.textContent = '停止游戏';
    minimizeBtn.style.display = '';
    appendLog(`游戏进程已启动（PID ${result.pid}）`, 'l-ok');
    appendLog(`${result.modCount} 个模组 · 内存 ${result.memory.min}–${result.memory.max} MB · Java ${result.java.split('\\').pop()}`, 'l-sys');
    showRunningCard({
      versionId: version.id,
      startedAt: Date.now(),
      modCount: result.modCount,
      memory: result.memory,
      pid: result.pid,
    });
    // 兜底：等不到"已就绪"信号（例如老版本没有这行日志）时，60 秒后自动收起
    setTimeout(() => {
      if (overlay.parentNode) {
        hint.textContent = '游戏窗口应该已经出现了，没看到就切到任务栏看看';
        closeOverlay();
      }
    }, 60000);
    return { ok: true, ...result };
  } catch (err) {
    launching = false;
    clearInterval(barTimer);
    off();
    bar.style.background = 'linear-gradient(90deg,#ff8f8f,#d4514a)';
    bar.style.width = '100%';
    appendLog(`启动失败：${err.message}`, 'l-err');
    hint.textContent = '可以直接关掉这个窗口，按提示处理后重试';
    if (/后台运行|已经在运行/.test(err.message)) showExternalConflict(err.message);
    cancelBtn.remove();
    const close = document.createElement('button');
    close.className = 'btn sm';
    close.textContent = '关闭';
    close.addEventListener('click', () => overlay.remove());
    overlay.querySelector('.launch-card').appendChild(close);
    return { ok: false, error: err.message };
  }
}
