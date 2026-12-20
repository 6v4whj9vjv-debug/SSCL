'use strict';

// LittleSkin 皮肤库：搜索与下载（公开接口，无需登录）
const fs = require('fs');
const path = require('path');
const https = require('https');
const { URL } = require('url');

const BASE = 'https://littleskin.cn';
const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${require('./appinfo').UA}`;

function get(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('重定向次数过多'));
    const target = new URL(url);
    const req = https.get(
      {
        hostname: target.hostname,
        path: `${target.pathname}${target.search}`,
        headers: { 'User-Agent': UA, Accept: '*/*', 'X-Requested-With': 'XMLHttpRequest' },
        timeout: 20000,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(get(new URL(res.headers.location, target).toString(), redirects + 1));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`皮肤站返回 HTTP ${res.statusCode}`));
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ buffer: Buffer.concat(chunks), type: res.headers['content-type'] || '' }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('连接皮肤站超时')));
    req.on('error', reject);
  });
}

async function searchSkins(keyword, page = 1) {
  const url = `${BASE}/skinlib/list?filter=skin&q=${encodeURIComponent(keyword || '')}&page=${Math.max(1, page)}`;
  const res = await get(url);
  let data;
  try {
    data = JSON.parse(res.buffer.toString('utf8'));
  } catch (_) {
    throw new Error('皮肤站返回了无法解析的数据');
  }
  const items = (data.data || []).map((item) => ({
    tid: item.tid,
    name: item.name,
    type: item.type,
    likes: item.likes || 0,
    uploader: item.nickname || '',
    preview: `${BASE}/preview/${item.tid}`,
    page: `${BASE}/skinlib/show/${item.tid}`,
  }));
  return {
    items,
    page: data.current_page || page,
    lastPage: data.last_page || page,
    total: data.total || items.length,
  };
}

// 按 tid 下载原图，保存到皮肤目录
async function downloadSkin(tid, targetDir, fallbackName = '') {
  const infoRes = await get(`${BASE}/skinlib/info/${tid}`);
  let info;
  try {
    info = JSON.parse(infoRes.buffer.toString('utf8'));
  } catch (_) {
    throw new Error('读取皮肤信息失败');
  }
  if (!info || !info.hash) throw new Error('该皮肤没有可下载的贴图');
  const png = await get(`${BASE}/textures/${info.hash}`);
  if (!png.buffer.length || png.buffer[0] !== 0x89 || png.buffer[1] !== 0x50) {
    throw new Error('下载到的文件不是 PNG 贴图');
  }
  fs.mkdirSync(targetDir, { recursive: true });
  const safe = String(info.name || fallbackName || `littleskin-${tid}`).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
  let target = path.join(targetDir, `${safe}-${tid}.png`);
  fs.writeFileSync(target, png.buffer);
  return { path: target, name: info.name || fallbackName || `littleskin-${tid}`, type: info.type || 'steve', size: png.buffer.length };
}

module.exports = { searchSkins, downloadSkin };
