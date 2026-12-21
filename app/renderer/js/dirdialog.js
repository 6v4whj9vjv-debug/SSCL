import { call } from './api.js';
import { esc, icon, openModal, toast, confirmDialog } from './ui.js';

// 游戏目录弹窗：当前目录 + 上一次目录 + 探测到的其它目录
// 以前点「自动检测」直接改配置、不问一句，一键就把玩家自己的东西"变没了"，
// 现在任何切换都要先看到"从哪来、到哪去、各有多少版本"，并且随时能恢复上一次。
export async function openGameDirDialog({ onChanged } = {}) {
  let data = await call('game:dirs');

  const modal = openModal({
    title: '游戏目录',
    wide: true,
    body: '<div id="gdBody" style="min-height:120px"></div>',
    footer: `<button class="btn ghost" data-close>关闭</button>
      <button class="btn" id="gdPick">${icon('folderOpen')}选择其它目录</button>`,
    onMount(el, close) {
      const body = el.querySelector('#gdBody');

      const render = () => {
        const current = data.current || { path: '', count: 0 };
        const previous = data.previous;
        const others = data.others || [];
        body.innerHTML = `
          <div class="gd-now">
            <div class="gd-label">当前读取的游戏目录</div>
            <div class="gd-path mono selectable">${esc(current.path)}</div>
            <div class="gd-meta">这里有 <b>${current.count}</b> 个版本实例</div>
          </div>
          ${
            previous
              ? `<div class="gd-row">
                  <div class="gd-row-main">
                    <div class="gd-row-title">上一次用的目录</div>
                    <div class="gd-row-path mono">${esc(previous.path)}<span class="dim"> · ${previous.count} 个版本</span></div>
                  </div>
                  <button class="btn sm" data-restore="${esc(previous.path)}">恢复上一次</button>
                </div>`
              : ''
          }
          <div class="gd-section">探测到的其它游戏目录</div>
          ${
            others.length
              ? others
                  .map(
                    (item) => `<div class="gd-row">
                      <div class="gd-row-main">
                        <div class="gd-row-path mono">${esc(item.path)}</div>
                        <div class="gd-row-title dim">${item.count} 个版本实例</div>
                      </div>
                      <button class="btn sm" data-switch="${esc(item.path)}">切到这个目录</button>
                    </div>`,
                  )
                  .join('')
              : '<div class="gd-empty">没有探测到别的游戏目录，可以用下面的「选择其它目录」手动指定。</div>'
          }
          <p class="gd-tip">切换只改启动器从哪里读版本、模组和存档，<b>不会移动或删除任何文件</b>；原来的目录会记着，随时能点「恢复上一次」切回去。</p>`;

        body.querySelectorAll('[data-switch]').forEach((btn) => {
          btn.addEventListener('click', () => doSwitch(btn.dataset.switch));
        });
        const restore = body.querySelector('[data-restore]');
        if (restore) {
          restore.addEventListener('click', async () => {
            restore.disabled = true;
            try {
              const res = await call('game:restore-dir');
              toast(`已恢复到 ${res.after.path}（${res.after.count} 个版本）`, 'ok', 4200);
              close();
              if (onChanged) onChanged(res);
            } catch (err) {
              restore.disabled = false;
              toast(`恢复失败：${err.message}`, 'err', 4600);
            }
          });
        }
      };

      const doSwitch = async (dir) => {
        let info = { path: dir, count: 0 };
        try {
          info = await call('game:dir-info', { dir });
        } catch (_) {
          /* 目录不存在时后面会报错 */
        }
        const current = data.current || { path: '', count: 0 };
        const yes = await confirmDialog({
          title: '切换游戏目录',
          message:
            `现在读取：${current.path}（${current.count} 个版本）\n` +
            `切换到：${info.path}（${info.count} 个版本）\n\n` +
            '只改启动器读取的位置，不会移动或删除文件；如果整合包装在另一个目录，切过去就能在版本列表里看到。',
          confirmText: '切换过去',
        });
        if (!yes) return;
        try {
          const res = await call('game:switch-dir', { dir: info.path });
          toast(`已切换到 ${res.after.path}（${res.after.count} 个版本）`, 'ok', 4600);
          close();
          if (onChanged) onChanged(res);
        } catch (err) {
          toast(`切换失败：${err.message}`, 'err', 5200);
        }
      };

      el.querySelector('#gdPick').addEventListener('click', async () => {
        const picked = await call('settings:choose-dir');
        if (picked.canceled || !picked.path) return;
        await doSwitch(picked.path);
      });

      render();
    },
  });
  return modal;
}

// 首次启动：把本机能找到的游戏目录全列出来（每个带实例数），玩家选一次就记住。
// 之后启动器不再自己换目录，也就不会出现"装好的包看不见 / 目录被悄悄换掉"。
export async function openFirstRunDirDialog({ onDone } = {}) {
  const data = await call('game:scan-dirs');
  const dirs = data.dirs || [];
  const preferred =
    dirs.find((item) => item.current) || dirs.find((item) => item.hasLast) || dirs[0] || null;
  let selected = preferred ? preferred.path : '';

  return openModal({
    title: '先选一个游戏目录',
    wide: true,
    body: `<div id="fsBody" style="min-height:120px"></div>`,
    footer: `<button class="btn ghost" data-later>稍后再说</button>
      <button class="btn" id="fsPick">${icon('folderOpen')}选择其它目录</button>
      <button class="btn primary" id="fsOk" ${selected ? '' : 'disabled'}>用这个目录</button>`,
    onMount(el, close) {
      const body = el.querySelector('#fsBody');
      const okBtn = el.querySelector('#fsOk');

      const render = () => {
        body.innerHTML = `
          <p class="text-xs muted" style="margin:0 0 10px;line-height:1.8">
            启动器扫了一遍本机，找到下面这些游戏目录。选一个以后就固定用它，不会再自动切换；
            以后想换，点首页的目录行就行。
          </p>
          <div class="fs-list">
            ${
              dirs.length
                ? dirs
                    .map(
                      (item) => `<label class="fs-row ${item.path === selected ? 'active' : ''}">
                        <input type="radio" name="fsDir" value="${esc(item.path)}" ${item.path === selected ? 'checked' : ''}>
                        <span class="fs-main">
                          <span class="fs-path mono">${esc(item.path)}</span>
                          <span class="fs-meta">${item.count} 个实例${item.hasLast ? ' · 包含你上次玩的版本' : ''}${item.current ? ' · 当前正在用' : ''}${item.origin ? ` · ${esc(item.origin)}` : ''}</span>
                        </span>
                      </label>`,
                    )
                    .join('')
                : '<div class="gd-empty">没有扫描到带 versions 的游戏目录，用下面的「选择其它目录」手动指定。</div>'
            }
          </div>`;
        body.querySelectorAll('input[name="fsDir"]').forEach((input) => {
          input.addEventListener('change', () => {
            selected = input.value;
            body.querySelectorAll('.fs-row').forEach((row) => row.classList.toggle('active', row.querySelector('input').checked));
            okBtn.disabled = !selected;
          });
        });
      };

      const choose = async (dir) => {
        try {
          const res = await call('game:choose-dir', { dir });
          toast(`已锁定游戏目录：${res.after.path}（${res.after.count} 个实例）`, 'ok', 4600);
          close();
          if (onDone) onDone(res);
        } catch (err) {
          toast(`这个目录用不了：${err.message}`, 'err', 5200);
        }
      };

      okBtn.addEventListener('click', () => {
        if (selected) choose(selected);
      });
      el.querySelector('#fsPick').addEventListener('click', async () => {
        const picked = await call('settings:choose-dir');
        if (picked.canceled || !picked.path) return;
        await choose(picked.path);
      });
      el.querySelector('[data-later]').addEventListener('click', () => {
        close();
        if (onDone) onDone(null);
      });

      render();
    },
  });
}

