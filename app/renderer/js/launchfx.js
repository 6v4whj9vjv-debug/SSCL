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

function fmtElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${mm}:${ss}`;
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
export function showRunningCard({ versionId, startedAt, modCount, memory, pid, ready }) {
  clearRunningCard();
  currentVersionId = versionId;
  const since = startedAt || Date.now();
  const card = document.createElement('div');
  card.className = 'run-card';
  const infoLine = `${modCount != null ? `${modCount} 个模组` : '模组数量未知'}${memory ? ` · 内存 ${memory.min}–${memory.max} MB` : ''}${pid ? ` · PID ${pid}` : ''}`;
  card.dataset.info = infoLine;
  card.innerHTML = `
    <div class="rc-head">
      <span class="rc-dot"></span>
      <b>${esc(versionId)}</b>
      <span class="rc-time" id="rcTime">00:00</span>
    </div>
    <div class="rc-sub" id="rcSub">${ready ? `已进入游戏 · ${esc(infoLine)}` : `游戏正在加载（黑屏属于正常）<br>${esc(infoLine)}`}</div>
    <div class="rc-actions">
      <button class="btn sm" data-rc-log>查看日志</button>
      <button class="btn sm danger" data-rc-stop>停止游戏</button>
      <button class="btn sm ghost" data-rc-hide>收起</button>
    </div>`;
  document.body.appendChild(card);
  runningCard = card;

  const timeEl = card.querySelector('#rcTime');
  const tick = () => {
    if (timeEl) timeEl.textContent = fmtElapsed(Date.now() - since);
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
    const list = await call('launch:status');
    if (!list || !list.length) return;
    const first = list[0];
    showRunningCard({ versionId: first.versionId || first.id, startedAt: first.startedAt, pid: first.pid, ready: true });
  } catch (_) {
    /* 没运行就什么都不做 */
  }
}

// 游戏退出（正常关闭或崩溃）时把卡片收掉；加载完成时把卡片状态改成"已进入游戏"
onEvent((event) => {
  if (!event) return;
  if (event.type === 'launch-exit') {
    if (!event.versionId || event.versionId === currentVersionId || !currentVersionId) clearRunningCard();
    return;
  }
  if (event.type === 'launch-ready' && runningCard) {
    const sub = runningCard.querySelector('#rcSub');
    if (sub) sub.textContent = `已进入游戏 · ${runningCard.dataset.info || ''}`;
  }
});

/* ------------------------------ 启动前确认 ------------------------------ */

async function askLaunch({ version, modCount, memory }) {
  return new Promise((resolve) => {
    openModal({
      title: '确认启动',
      body: `<div class="col" style="gap:6px">
        <div class="kv"><span>版本</span><span>${esc(version.id)}</span></div>
        <div class="kv"><span>加载器</span><span>${esc(version.loader.label)}</span></div>
        <div class="kv"><span>模组</span><span>${modCount} 个${modCount ? '' : '（这个版本没有模组）'}</span></div>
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
    const go = await askLaunch({ version, modCount, memory });
    if (!go) return { ok: false, canceled: true };
  }

  if (settings.launchAnimation === false) {
    try {
      const res = await call('versions:launch', { id: version.id });
      toast(`${version.id} 已启动（${modCount} 个模组）`, 'ok', 2800);
      showRunningCard({ versionId: version.id, startedAt: Date.now(), modCount: res.modCount, memory: res.memory, pid: res.pid });
      return { ok: true, ...res };
    } catch (err) {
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
    hint.textContent = '游戏正在加载，黑屏属于正常，通常 10–30 秒';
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
    cancelBtn.remove();
    const close = document.createElement('button');
    close.className = 'btn sm';
    close.textContent = '关闭';
    close.addEventListener('click', () => overlay.remove());
    overlay.querySelector('.launch-card').appendChild(close);
    return { ok: false, error: err.message };
  }
}
