import { call } from '../api.js';
import { $, icon, esc, toast } from '../ui.js';

export async function mount(container, ctx) {
  let settings = await call('settings:get');
  let javaList = [];
  let memoryInfo = { presets: [], min: 1024, max: 4096, total: 0, reason: '' };
  try {
    memoryInfo = await call('memory:summary');
  } catch (_) {
    /* 取不到就退回默认值，不阻塞页面 */
  }

  async function detectJava() {
    try {
      javaList = await call('java:detect');
    } catch (_) {
      javaList = [];
    }
  }

  await detectJava();

  function render() {
    const memory = settings.memory || { min: 1024, max: 4096 };
    // 滑杆上限跟着物理内存走：不可能分配超过本机内存的堆，避免"多打一个零"
    const totalMem = Number(memoryInfo.total) || 0;
    const sliderMax = totalMem ? Math.max(1024, Math.min(16384, Math.floor((totalMem * 0.9) / 512) * 512)) : 16384;
    const sliderMin = totalMem ? Math.max(512, Math.min(8192, Math.floor((totalMem * 0.5) / 512) * 512)) : 8192;
    const overLimit = totalMem && memory.max > totalMem;
    container.innerHTML = `
      <div class="page-head">
        <div class="head-row">
          <div class="grow">
            <h1>默认配置</h1>
            <p class="page-sub">这些参数会用于所有版本的启动，未单独设置时按这里的配置执行。</p>
          </div>
        </div>
      </div>

      <div class="cfg-grid">
        <div class="panel">
          <div class="panel-head"><h3>账户与 Java</h3></div>
          <div class="pad">
            <div class="field"><label>当前账户</label>
              <div class="row" style="gap:8px">
                <input class="input" id="dAccountName" value="${esc(settings.account.name)}" readonly>
                <button class="btn sm" id="dAccountEdit">${icon('user')}账户设置</button>
              </div>
              <span class="hint">${settings.account.type === 'msa' ? '正版账户' : '离线账户'}：昵称与登录方式统一在「账户设置」里修改</span>
            </div>
            <div class="field mt-14"><label>Java 运行环境</label>
              <div class="row">
                <select class="input" id="dJava">
                  <option value="">自动检测（推荐）</option>
                  ${javaList
                    .map(
                      (j) => `<option value="${esc(j.path)}" ${settings.javaPath === j.path ? 'selected' : ''}>Java ${j.major} · ${esc(j.path)}</option>`,
                    )
                    .join('')}
                  ${settings.javaPath && !javaList.some((j) => j.path === settings.javaPath)
                    ? `<option value="${esc(settings.javaPath)}" selected>${esc(settings.javaPath)}</option>`
                    : ''}
                </select>
              </div>
              <div class="inline-actions mt-14">
                <button class="btn sm" id="dJavaDetect">${icon('refresh')}重新检测</button>
                <button class="btn sm ghost" id="dJavaPick">${icon('folderOpen')}手动指定</button>
              </div>
              <div class="text-xs muted" style="margin-top:8px">检测到 ${javaList.length} 个 Java：${esc(javaList.map((j) => `Java ${j.major}`).join('、') || '无')}</div>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><h3>内存与窗口</h3><div class="grow"></div><span class="pill ${settings.memoryAuto ? 'on' : ''}" id="dMemPill">${settings.memoryAuto ? '自动分配' : '手动'}</span></div>
          <div class="pad">
            <div class="cfg-row" style="margin-bottom:6px">
              <div>
                <div class="cfg-label">自动内存分配</div>
                <div class="cfg-desc">按本机物理内存实时推荐堆大小，换电脑或加内存后不用重新手填；关掉就严格用下面的滑杆</div>
              </div>
              <button class="switch ${settings.memoryAuto ? 'on' : ''}" id="dMemAuto"></button>
            </div>
            <div class="text-xs muted" id="dMemHint" style="line-height:1.7;margin-bottom:10px">读取物理内存中…</div>
            ${
              overLimit
                ? `<div class="hint-bar" style="margin-bottom:10px">
                    <div class="hint-text"><b>最大内存填得比电脑内存还大</b>
                      <div class="text-xs muted">当前 ${memory.max} MB，本机只有 ${totalMem} MB。这样点启动游戏窗口会闪一下就没了，建议改成 ${Math.floor((totalMem * 0.7) / 512) * 512} MB 左右。</div>
                    </div>
                    <button class="btn sm primary" id="dMemFix">改成推荐值</button>
                  </div>`
                : ''
            }
            <div class="field"><label>最大内存 <span class="accent" id="dMaxLabel">${memory.max} MB</span></label>
              <input type="range" class="range" id="dMax" min="1024" max="${Math.max(sliderMax, memory.max)}" step="512" value="${memory.max}" style="width:100%">
            </div>
            <div class="field mt-14"><label>最小内存 <span class="accent" id="dMinLabel">${memory.min} MB</span></label>
              <input type="range" class="range" id="dMin" min="512" max="${Math.max(sliderMin, memory.min)}" step="512" value="${memory.min}" style="width:100%">
            </div>
            <div class="inline-actions mt-14">
              <button class="btn sm" id="dMemApply">${icon('refresh')}按推荐值填写</button>
              <span class="text-xs muted">推荐值不会超过物理内存的 70%，给系统和其他程序留出空间</span>
            </div>
            <div class="row mt-20" style="gap:12px">
              <div class="field grow"><label>窗口宽度</label><input class="input" id="dW" type="number" value="${esc(settings.window.width)}"></div>
              <div class="field grow"><label>窗口高度</label><input class="input" id="dH" type="number" value="${esc(settings.window.height)}"></div>
            </div>
          </div>
        </div>

        <div class="panel" style="grid-column:1/-1">
          <div class="panel-head"><h3>JVM 参数预设</h3><div class="grow"></div><span class="text-xs muted">点一下只替换 GC 相关参数，你手写的 -D 参数会保留</span></div>
          <div class="pad">
            <div class="preset-row" id="dPresets">
              ${(memoryInfo.presets || [])
                .map(
                  (p) => `<button class="preset-card ${settings.jvmPreset === p.id ? 'active' : ''}" data-preset="${esc(p.id)}">
                    <span class="preset-name">${esc(p.name)}</span>
                    <span class="preset-note">${esc(p.note)}</span>
                  </button>`,
                )
                .join('')}
            </div>
            <div class="text-xs muted" style="margin-top:10px;line-height:1.7" id="dPresetState">
              当前 JVM 参数：<span class="mono">${esc(settings.jvmArgs || '（空，使用游戏默认）')}</span>
            </div>
          </div>
        </div>

        <div class="panel" style="grid-column:1/-1">
          <div class="panel-head"><h3>启动参数</h3></div>
          <div class="pad">
            <div class="cfg-grid">
              <div class="field"><label>额外 JVM 参数</label>
                <textarea class="input" id="dJvm" rows="3" placeholder="-XX:+UseG1GC -Dfile.encoding=UTF-8">${esc(settings.jvmArgs)}</textarea>
              </div>
              <div class="field"><label>额外游戏参数</label>
                <textarea class="input" id="dGame" rows="3" placeholder="--fullscreen">${esc(settings.gameArgs)}</textarea>
              </div>
            </div>
            <div class="inline-actions mt-20">
              <button class="btn primary" id="dSave">${icon('save')}保存配置</button>
              <button class="btn ghost" id="dOpenCfg">${icon('folderOpen')}打开配置文件</button>
            </div>
            <div class="text-xs muted" style="margin-top:10px">配置文件位置：${esc((ctx.appInfo && ctx.appInfo.userData) || '')}\\sscl.json</div>
          </div>
        </div>
      </div>`;

    const maxEl = $('#dMax', container);
    const minEl = $('#dMin', container);
    const hintEl = $('#dMemHint', container);
    if (hintEl) {
      const base = memoryInfo.reason || '读取不到物理内存信息，请手动设置';
      const autoNote = settings.memoryAuto ? '；当前已由启动器自动分配，下面的滑杆仅作参考' : '';
      const limitNote = totalMem ? ` 最大内存不要超过 ${sliderMax} MB，否则游戏窗口会闪一下就没了。` : '';
      hintEl.textContent = `${base}${autoNote}${limitNote}`;
    }
    maxEl.addEventListener('input', () => {
      $('#dMaxLabel', container).textContent = `${maxEl.value} MB`;
      if (Number(minEl.value) > Number(maxEl.value)) {
        minEl.value = maxEl.value;
        $('#dMinLabel', container).textContent = `${minEl.value} MB`;
      }
    });
    minEl.addEventListener('input', () => {
      $('#dMinLabel', container).textContent = `${minEl.value} MB`;
    });

    $('#dMemAuto', container).addEventListener('click', async (e) => {
      const on = !e.currentTarget.classList.contains('on');
      e.currentTarget.classList.toggle('on', on);
      const pill = $('#dMemPill', container);
      if (pill) {
        pill.className = `pill ${on ? 'on' : ''}`;
        pill.textContent = on ? '自动分配' : '手动';
      }
      settings = await call('settings:patch', { memoryAuto: on });
      const hint = $('#dMemHint', container);
      if (hint) {
        hint.textContent = on
          ? `启动时按物理内存自动分配（${memoryInfo.min}–${memoryInfo.max} MB），换机器不用重填`
          : `${memoryInfo.reason || '手动设置'}；已关闭自动分配，按下面滑杆执行`;
      }
      toast(on ? '已开启自动内存分配' : '已关闭自动内存分配', 'ok', 2200);
    });

    const fixBtn = $('#dMemFix', container);
    if (fixBtn) {
      fixBtn.addEventListener('click', () => {
        const suggested = Math.floor((totalMem * 0.7) / 512) * 512;
        maxEl.value = suggested;
        $('#dMaxLabel', container).textContent = `${suggested} MB`;
        if (Number(minEl.value) > suggested) {
          minEl.value = suggested;
          $('#dMinLabel', container).textContent = `${suggested} MB`;
        }
        toast(`已改成推荐值 ${suggested} MB，记得点下面的「保存配置」`, 'ok', 3200);
      });
    }
    $('#dMemApply', container).addEventListener('click', async (e) => {
      e.currentTarget.classList.add('disabled');
      try {
        const res = await call('memory:apply-recommend');
        memoryInfo = { ...memoryInfo, ...res };
        maxEl.value = res.max;
        minEl.value = res.min;
        $('#dMaxLabel', container).textContent = `${res.max} MB`;
        $('#dMinLabel', container).textContent = `${res.min} MB`;
        const auto = $('#dMemAuto', container);
        if (auto) auto.classList.add('on');
        const pill = $('#dMemPill', container);
        if (pill) {
          pill.className = 'pill on';
          pill.textContent = '自动分配';
        }
        const hint = $('#dMemHint', container);
        if (hint) hint.textContent = res.reason;
        settings = await call('settings:get');
        toast(`已按推荐值设置 ${res.min}–${res.max} MB 并开启自动分配`, 'ok', 3200);
      } catch (err) {
        toast(`设置失败：${err.message}`, 'err');
      } finally {
        e.currentTarget.classList.remove('disabled');
      }
    });

    container.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.preset;
        try {
          const res = await call('memory:apply-preset', { presetId: id });
          container.querySelectorAll('[data-preset]').forEach((b) => b.classList.toggle('active', b === btn));
          const state = $('#dPresetState', container);
          if (state) state.innerHTML = `当前 JVM 参数：<span class="mono">${esc(res.jvmArgs || '（空，使用游戏默认）')}</span>`;
          const extra = $('#dJvm', container);
          if (extra) extra.value = res.jvmArgs;
          settings = await call('settings:get');
          toast(`已套用「${res.preset.name}」`, 'ok', 2600);
        } catch (err) {
          toast(`套用失败：${err.message}`, 'err');
        }
      });
    });

    $('#dAccountEdit', container).addEventListener('click', async () => {
      const { openAccountDialog } = await import('../account.js');
      openAccountDialog({
        onChanged: async () => {
          settings = await call('settings:get');
          render();
        },
      });
    });
    $('#dJavaDetect', container).addEventListener('click', async () => {
      await detectJava();
      toast(`检测到 ${javaList.length} 个 Java`, javaList.length ? 'ok' : 'warn');
      render();
    });
    $('#dJavaPick', container).addEventListener('click', async () => {
      const res = await call('settings:choose-file', { filters: [{ name: 'java', extensions: ['exe'] }], title: '选择 java.exe' });
      if (res.canceled) return;
      settings = await call('settings:patch', { javaPath: res.path });
      toast('已指定 Java 路径', 'ok');
      render();
    });
    $('#dSave', container).addEventListener('click', async () => {
      const patch = {
        javaPath: $('#dJava', container).value,
        memory: {
          min: Number($('#dMin', container).value),
          max: Number($('#dMax', container).value),
        },
        // 手动保存即视为"我要自己定"，关闭自动分配，避免滑杆被忽略
        memoryAuto: false,
        window: {
          width: Number($('#dW', container).value) || 1280,
          height: Number($('#dH', container).value) || 800,
        },
        jvmArgs: $('#dJvm', container).value.trim(),
        gameArgs: $('#dGame', container).value.trim(),
      };
      if (patch.memory.min > patch.memory.max) patch.memory.min = patch.memory.max;
      // 超过物理内存的数值直接拦住，而不是存下去让游戏闪退
      if (totalMem && patch.memory.max > totalMem) {
        toast(
          `这个数值超过你电脑的可用内存：填了 ${patch.memory.max} MB，本机只有 ${totalMem} MB，请调到 ${Math.floor((totalMem * 0.7) / 512) * 512} MB 以下`,
          'err',
          6000,
        );
        return;
      }
      settings = await call('settings:patch', patch);
      toast('默认配置已保存（已切换为手动内存）', 'ok', 2600);
      render();
    });
    $('#dOpenCfg', container).addEventListener('click', () => {
      const p = ctx.appInfo ? ctx.appInfo.userData : '';
      if (p) call('app:open-path', { target: p });
    });
  }

  render();
  return { onEvent() {} };
}
