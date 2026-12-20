const S = 'fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"';

export const ICONS = {
  home: `<path d="M4 10.5 12 4l8 6.5"/><path d="M6.2 10v9.5h11.6V10"/>`,
  package: `<path d="M12 3.2 20 7.6v8.8L12 20.8 4 16.4V7.6L12 3.2z"/><path d="M4 7.6 12 12l8-4.4M12 12v8.8"/>`,
  folder: `<path d="M4 7.2A1.8 1.8 0 0 1 5.8 5.4h3.4L11.4 8h6.8A1.8 1.8 0 0 1 20 9.8v7.4a1.8 1.8 0 0 1-1.8 1.8H5.8A1.8 1.8 0 0 1 4 17.2V7.2z"/>`,
  puzzle: `<path d="M6.2 6.2h4.1a1.8 1.8 0 0 0 3.4 0h3.8a1.6 1.6 0 0 1 1.6 1.6v3.3a1.8 1.8 0 0 1 0 3.6v3.5a1.6 1.6 0 0 1-1.6 1.6h-3.3a1.8 1.8 0 0 0-3.6 0H6.2a1.6 1.6 0 0 1-1.6-1.6v-3.4a1.8 1.8 0 0 1 0-3.6V7.8a1.6 1.6 0 0 1 1.6-1.6z"/>`,
  palette: `<path d="M12 4a8 8 0 0 0 0 16c1.3 0 1.8-.9 1.8-1.8 0-1.5 1-2.2 2.3-2.2H18a2.6 2.6 0 0 0 2.6-2.6C20.6 8 16.8 4 12 4z"/><circle cx="8.7" cy="9.3" r="1"/><circle cx="12" cy="7.6" r="1"/><circle cx="15.7" cy="9.5" r="1"/>`,
  sparkles: `<path d="M11 3.8 12.7 8.6 17.5 10.3 12.7 12 11 16.8 9.3 12 4.5 10.3 9.3 8.6 11 3.8z"/><path d="M17.6 15.2l.9 2.4 2.4.9-2.4.9-.9 2.4-.9-2.4-2.4-.9 2.4-.9.9-2.4z"/>`,
  archive: `<rect x="3.6" y="4.6" width="16.8" height="4.2" rx="1.4"/><path d="M5.6 8.8v9a1.6 1.6 0 0 0 1.6 1.6h9.6a1.6 1.6 0 0 0 1.6-1.6v-9"/><path d="M10 13h4"/>`,
  grid: `<rect x="4" y="4" width="6.6" height="6.6" rx="1.6"/><rect x="13.4" y="4" width="6.6" height="6.6" rx="1.6"/><rect x="4" y="13.4" width="6.6" height="6.6" rx="1.6"/><rect x="13.4" y="13.4" width="6.6" height="6.6" rx="1.6"/>`,
  server: `<rect x="4" y="4.4" width="16" height="6.2" rx="1.8"/><rect x="4" y="13.4" width="16" height="6.2" rx="1.8"/><path d="M7.4 7.5h.01M7.4 16.5h.01M11 7.5h4M11 16.5h4"/>`,
  link: `<path d="M10.2 13.8a4.2 4.2 0 0 0 6 0l2.2-2.2a4.2 4.2 0 1 0-6-6L11.3 6.7"/><path d="M13.8 10.2a4.2 4.2 0 0 0-6 0l-2.2 2.2a4.2 4.2 0 1 0 6 6l1.1-1.1"/>`,
  sliders: `<path d="M4.5 8.2h8.4M17.4 8.2h2.1M4.5 15.8h2.6M11.6 15.8h7.9"/><circle cx="15.1" cy="8.2" r="2.1"/><circle cx="9.4" cy="15.8" r="2.1"/>`,
  user: `<circle cx="12" cy="8.8" r="3.5"/><path d="M5.4 19.6a6.9 6.9 0 0 1 13.2 0"/>`,
  globe: `<circle cx="12" cy="12" r="8"/><path d="M4.2 12h15.6"/><path d="M12 4c2.2 2.3 3.3 5 3.3 8s-1.1 5.7-3.3 8c-2.2-2.3-3.3-5-3.3-8S9.8 6.3 12 4z"/>`,
  gear: `<circle cx="12" cy="12" r="3"/><path d="M12 3.6v2M12 18.4v2M4.9 7.5l1.7 1M17.4 15.5l1.7 1M4.9 16.5l1.7-1M17.4 8.5l1.7-1"/><circle cx="12" cy="12" r="8.1"/>`,
  chevronDown: `<path d="M6.5 9.5 12 15l5.5-5.5"/>`,
  chevronLeft: `<path d="M14.5 5.5 8 12l6.5 6.5"/>`,
  chevronRight: `<path d="M9.5 5.5 16 12l-6.5 6.5"/>`,
  download: `<path d="M12 4v11m0 0 4-4m-4 4-4-4M5 19.2h14"/>`,
  upload: `<path d="M12 16V5m0 0 4 4m-4-4-4 4M5 19.2h14"/>`,
  bell: `<path d="M18 8.8a6 6 0 1 0-12 0c0 4.4-1.6 5.7-1.6 5.7h15.2S18 13.2 18 8.8z"/><path d="M10.3 18a2 2 0 0 0 3.4 0"/>`,
  search: `<circle cx="11" cy="11" r="6.2"/><path d="M15.6 15.6 20 20"/>`,
  refresh: `<path d="M4.6 12a7.4 7.4 0 0 1 12.6-5.2M19.4 12a7.4 7.4 0 0 1-12.6 5.2"/><path d="M17.4 3.6v3.9h-3.9M6.6 20.4v-3.9h3.9"/>`,
  trash: `<path d="M5 7h14M9.6 7V5.4A1.4 1.4 0 0 1 11 4h2a1.4 1.4 0 0 1 1.4 1.4V7"/><path d="M7 7l.8 12a1.6 1.6 0 0 0 1.6 1.4h5.2a1.6 1.6 0 0 0 1.6-1.4L17 7"/>`,
  folderOpen: `<path d="M3.6 8.4V6.6A1.6 1.6 0 0 1 5.2 5h3.4l1.8 2.2h7A1.6 1.6 0 0 1 19 8.8"/><path d="M3.4 9.6h17L18.8 17a1.6 1.6 0 0 1-1.6 1.3H5.6A1.6 1.6 0 0 1 4 17.3L3.4 9.6z"/>`,
  close: `<path d="M6.4 6.4 17.6 17.6M17.6 6.4 6.4 17.6"/>`,
  check: `<path d="M5 12.6l4.5 4.4L19 7.4"/>`,
  plus: `<path d="M12 5.2v13.6M5.2 12h13.6"/>`,
  star: `<path d="M12 4.4l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4-3.9-3.8 5.4-.8z"/>`,
  copy: `<rect x="9" y="9" width="11" height="11" rx="2.2"/><path d="M15 6.6V6a2 2 0 0 0-2-2H6.4a2 2 0 0 0-2 2v6.6a2 2 0 0 0 2 2h.6"/>`,
  external: `<path d="M14 4.6h5.4V10"/><path d="M19.4 4.6 12 12"/><path d="M18 14v4.4a1.6 1.6 0 0 1-1.6 1.6H5.6A1.6 1.6 0 0 1 4 18.4V7.6A1.6 1.6 0 0 1 5.6 6H10"/>`,
  play: `<path d="M8.2 5.6 19 12 8.2 18.4z"/>`,
  stop: `<rect x="6.6" y="6.6" width="10.8" height="10.8" rx="2.2"/>`,
  arrowRight: `<path d="M4.6 12h14.2m0 0-5.2-5.2m5.2 5.2-5.2 5.2"/>`,
  arrowUpRight: `<path d="M7 17 17 7m0 0H9.2M17 7v7.8"/>`,
  alert: `<path d="M12 4.4 20.6 19H3.4L12 4.4z"/><path d="M12 10v4.2M12 16.9h.01"/>`,
  info: `<circle cx="12" cy="12" r="8.1"/><path d="M12 11.2v5.2M12 8.2h.01"/>`,
  chart: `<path d="M7.4 17.4V11.6M12 17.4V7.2M16.6 17.4v-3.6"/><path d="M4.6 20h14.8"/>`,
  gamepad: `<rect x="3.4" y="7.8" width="17.2" height="9" rx="4.2"/><path d="M8.2 12.3h2.4M9.4 11.1v2.4"/><circle cx="15.4" cy="12.6" r="1"/><circle cx="17.3" cy="10.8" r="1"/>`,
  cube: `<path d="M12 3.2 20 7.6v8.8L12 20.8 4 16.4V7.6L12 3.2z"/><path d="M4 7.6 12 12l8-4.4M12 12v8.8"/>`,
  cpu: `<rect x="7.2" y="7.2" width="9.6" height="9.6" rx="2"/><path d="M10 3.6v2.2M14 3.6v2.2M10 18.2v2.2M14 18.2v2.2M3.6 10h2.2M3.6 14h2.2M18.2 10h2.2M18.2 14h2.2"/>`,
  wifi: `<path d="M4.8 10.2a10.4 10.4 0 0 1 14.4 0M7.6 13.2a6.6 6.6 0 0 1 8.8 0M10.4 16.1a2.7 2.7 0 0 1 3.2 0"/><circle cx="12" cy="19" r=".9"/>`,
  image: `<rect x="4" y="5" width="16" height="14" rx="2.2"/><circle cx="8.8" cy="9.8" r="1.4"/><path d="M5 17.2l4.6-4.6L14 17l1.9-1.9 3 3"/>`,
  save: `<path d="M5.2 5h10.2L19 8.6V19H5.2z"/><path d="M9 5v4.8h5.6V5M8.6 19v-5.2h6.8V19"/>`,
  shield: `<path d="M12 3.6 19 6.2v5.4c0 4.3-3 7.1-7 8.8-4-1.7-7-4.5-7-8.8V6.2L12 3.6z"/><path d="M9.2 12.1l2 2 3.6-3.8"/>`,
  globeSmall: `<circle cx="12" cy="12" r="8"/><path d="M4.2 12h15.6M12 4c2 2.6 3 5.3 3 8s-1 5.4-3 8c-2-2.6-3-5.3-3-8s1-5.4 3-8z"/>`,
  key: `<circle cx="8.4" cy="12" r="3.4"/><path d="M11.8 12h8.4M17 12v3M19.6 12v2.4"/>`,
};

export function icon(name, extra = '') {
  const body = ICONS[name] || '';
  return `<svg viewBox="0 0 24 24" ${S} ${extra}>${body}</svg>`;
}

export function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function fmtDate(value) {
  if (!value) return '未知';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '未知';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function timeAgo(ts) {
  const diff = Date.now() - Number(ts || 0);
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 3600 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  return `${Math.floor(diff / 86400000)} 天前`;
}

export function toast(message, kind = 'info', duration = 2600) {
  const layer = $('#toastLayer');
  if (!layer) return;
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `<span class="dot"></span><div>${esc(message)}</div>`;
  layer.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 220);
  }, duration);
}

export function openModal({ title, body, footer = '', wide = false, onMount }) {
  const layer = $('#modalLayer');
  layer.innerHTML = `
    <div class="modal ${wide ? 'wide' : ''}">
      <div class="modal-head">
        <h2>${esc(title || '')}</h2>
        <div class="grow"></div>
        <button class="icon-btn" data-close>${icon('close')}</button>
      </div>
      <div class="modal-body">${body || ''}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
    </div>`;
  layer.classList.add('show');
  const close = () => {
    layer.classList.remove('show');
    layer.innerHTML = '';
  };
  layer.querySelectorAll('[data-close]').forEach((btn) => btn.addEventListener('click', close));
  layer.addEventListener('click', (e) => {
    if (e.target === layer) close();
  });
  const modalEl = layer.querySelector('.modal');
  if (onMount) onMount(modalEl, close);
  return { close, el: modalEl };
}

export function confirmDialog({ title, message, confirmText = '确认', danger = false }) {
  return new Promise((resolve) => {
    const { close } = openModal({
      title,
      body: `<div style="font-size:12.5px;line-height:1.8;color:var(--text-dim)">${esc(message)}</div>`,
      footer: `<button class="btn ghost" data-cancel>取消</button>
               <button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(confirmText)}</button>`,
      onMount(el, closeFn) {
        el.querySelector('[data-cancel]').addEventListener('click', () => {
          closeFn();
          resolve(false);
        });
        el.querySelector('[data-ok]').addEventListener('click', () => {
          closeFn();
          resolve(true);
        });
      },
    });
    setTimeout(() => {
      if (!$('#modalLayer').classList.contains('show')) resolve(false);
    }, 0);
    void close;
  });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(String(text));
    toast('已复制到剪贴板', 'ok', 1600);
    return true;
  } catch (_) {
    toast('复制失败，请手动选择文本', 'err');
    return false;
  }
}

export function el(html) {
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  return template.content.firstElementChild;
}
