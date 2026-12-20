import { call, onEvent } from './api.js';
import { esc, toast } from './ui.js';

/*
 * 离线安装包首次启动向导：
 *   1. 填离线昵称（默认 Steve）
 *   2. 自动补 libraries 和 assets（带进度、速度、失败重试）
 *   3. 完成，直接进启动器开始游戏
 */

const PHASE_LABEL = { libs: '依赖库', assets: '游戏资源' };

function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export async function openSetupWizard({ onDone } = {}) {
  let status = await call('setup:status');
  const overlay = document.createElement('div');
  overlay.className = 'launch-overlay setup-overlay';
  document.body.appendChild(overlay);

  const close = () => overlay.remove();

  function stepNickname() {
    overlay.innerHTML = `
      <div class="launch-card setup-card">
        <div class="lc-head">
          <img class="lc-cube" src="../assets/icon.png" alt="" draggable="false" />
          <div>
            <h3>欢迎使用 SSCL</h3>
            <div class="lc-sub">第一个问题：进游戏叫什么名字？</div>
          </div>
        </div>
        <div class="col" style="gap:10px;margin-top:18px">
          <label class="col" style="gap:6px">
            <span class="text-xs muted">游戏昵称（离线账户）</span>
            <input class="input" id="setupNick" maxlength="16" value="${esc(status.nickname || 'Steve')}">
          </label>
          <p class="text-xs muted" style="margin:0;line-height:1.8">
            这个名字会显示在游戏里，之后可以在「账户设置」里改。装好后启动器会自动补下游戏资源（材质、音效、语言包），
            大约 800 MB，需要联网，失败可以点重试。
          </p>
          <div class="row" style="gap:8px;margin-top:6px">
            <span class="text-xs muted" style="flex:1">安装目录：<span class="mono">${esc(status.gameDir || '')}</span></span>
            <button class="btn primary" id="setupNext">开始准备</button>
          </div>
        </div>
      </div>`;
    const input = overlay.querySelector('#setupNick');
    input.focus();
    input.select();
    const go = () => {
      const nickname = (input.value || '').trim() || 'Steve';
      stepDownload(nickname);
    };
    overlay.querySelector('#setupNext').addEventListener('click', go);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') go();
    });
  }

  async function stepDownload(nickname) {
    overlay.innerHTML = `
      <div class="launch-card setup-card">
        <div class="lc-head">
          <img class="lc-cube" src="../assets/icon.png" alt="" draggable="false" />
          <div>
            <h3>正在准备游戏环境</h3>
            <div class="lc-sub" id="setupPhase">检查依赖库…</div>
          </div>
        </div>
        <div style="margin-top:16px" class="progress"><i id="setupBar" style="width:4%"></i></div>
        <div class="row" style="gap:10px;margin-top:10px">
          <span class="text-xs muted" id="setupStat" style="flex:1">准备中…</span>
          <span class="pill" id="setupPill">0%</span>
        </div>
        <div class="console log-box" id="setupLog" style="height:120px;margin-top:12px"></div>
        <div class="row" style="gap:8px;margin-top:12px">
          <span class="text-xs muted" style="flex:1" id="setupHint">下载速度取决于网络，国内镜像失败会自动切换</span>
          <button class="btn sm" id="setupRetry" style="display:none">重试失败项</button>
          <button class="btn sm ghost" id="setupSkip">先跳过</button>
        </div>
      </div>`;

    const bar = overlay.querySelector('#setupBar');
    const stat = overlay.querySelector('#setupStat');
    const pill = overlay.querySelector('#setupPill');
    const phaseEl = overlay.querySelector('#setupPhase');
    const logBox = overlay.querySelector('#setupLog');
    const retryBtn = overlay.querySelector('#setupRetry');
    let failedItems = 0;

    const appendLog = (text) => {
      const line = document.createElement('div');
      line.textContent = text;
      logBox.appendChild(line);
      while (logBox.childElementCount > 120) logBox.removeChild(logBox.firstChild);
      logBox.scrollTop = logBox.scrollHeight;
    };

    const off = onEvent((event) => {
      if (!event || event.type !== 'setup-progress') return;
      if (event.log) {
        appendLog(event.log);
        return;
      }
      const phaseName = PHASE_LABEL[event.phase] || event.phase || '';
      if (event.label) phaseEl.textContent = `${phaseName}：${event.label}`;
      const total = Number(event.total) || 0;
      const done = Number(event.done) || 0;
      if (total > 0) {
        const ratio = Math.min(100, Math.round((done / total) * 100));
        bar.style.width = `${ratio}%`;
        pill.textContent = `${ratio}%`;
        pill.className = `pill ${ratio >= 100 ? 'on' : ''}`;
        const speed = event.speed ? `${(event.speed / 1024 / 1024).toFixed(2)} MB/s` : '';
        stat.textContent = `${phaseName} ${done}/${total} · ${fmtBytes(event.bytes)} ${speed}${event.failed ? ` · 失败 ${event.failed}` : ''}`;
        if (event.failed) failedItems = event.failed;
      } else if (event.label) {
        stat.textContent = event.label;
      }
    });

    overlay.querySelector('#setupSkip').addEventListener('click', async () => {
      off();
      await call('setup:finish', { nickname }).catch(() => {});
      close();
      toast('已跳过自动下载，进游戏前可在版本详情里点「补全依赖」', 'info', 4200);
      if (onDone) onDone();
    });

    retryBtn.addEventListener('click', async () => {
      retryBtn.disabled = true;
      retryBtn.textContent = '重试中…';
      appendLog('—— 重试失败的下载项 ——');
      try {
        const res = await call('setup:retry');
        failedItems = res.failed || 0;
        if (failedItems) appendLog(`仍有 ${failedItems} 个文件失败，可再试一次`);
        else appendLog('重试成功，失败项已补齐');
      } catch (err) {
        appendLog(`重试失败：${err.message}`);
      } finally {
        retryBtn.disabled = false;
        retryBtn.textContent = '重试失败项';
      }
    });

    appendLog('开始检查本机游戏文件…');
    let result = null;
    try {
      result = await call('setup:run');
    } catch (err) {
      off();
      appendLog(`准备失败：${err.message}`);
      phaseEl.textContent = '下载没有完成';
      bar.style.background = 'linear-gradient(90deg,#ff8f8f,#d4514a)';
      stat.textContent = '可以点「重试失败项」继续，或者先跳过、进启动器再补';
      retryBtn.style.display = '';
      return;
    }
    off();
    bar.style.width = '100%';
    pill.textContent = '100%';
    pill.className = 'pill on';
    failedItems = result.failed || 0;
    if (failedItems) {
      phaseEl.textContent = '有文件没下载成功';
      stat.textContent = `${failedItems} 个文件失败，可以点「重试失败项」再试一次`;
      retryBtn.style.display = '';
      appendLog('可以先重试；也可以先跳过，进游戏前在版本详情里补全依赖');
      return;
    }
    appendLog('游戏环境已就绪');
    stepDone(nickname, result);
  }

  async function stepDone(nickname, result) {
    await call('setup:finish', { nickname }).catch(() => {});
    const info = await call('app:info').catch(() => null);
    overlay.innerHTML = `
      <div class="launch-card setup-card">
        <div class="lc-head">
          <img class="lc-cube" src="../assets/icon.png" alt="" draggable="false" />
          <div>
            <h3>准备好了</h3>
            <div class="lc-sub">昵称 ${esc(nickname)} · ${status.bundle ? esc(status.bundle.versionId) : ''}</div>
          </div>
        </div>
        <div class="col" style="gap:6px;margin-top:16px">
          <div class="kv"><span>游戏目录</span><span class="mono selectable">${esc((info && info.gameDir) || status.gameDir || '')}</span></div>
          <div class="kv"><span>游戏资源</span><span>${result.assetsMissing === 0 ? '已全部就绪' : '部分缺失，进游戏前可补全'}</span></div>
          <div class="kv"><span>Java</span><span>启动器自带的 Java 21</span></div>
        </div>
        <div class="row" style="gap:8px;margin-top:18px;justify-content:flex-end">
          <button class="btn primary" id="setupStart">开始游戏</button>
        </div>
      </div>`;
    overlay.querySelector('#setupStart').addEventListener('click', () => {
      close();
      if (onDone) onDone();
    });
  }

  stepNickname();
  return { close };
}
