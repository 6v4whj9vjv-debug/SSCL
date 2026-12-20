'use strict';

/*
 * 检查更新：只认两种更新源
 *   1) GitHub Releases：填仓库地址 https://github.com/owner/repo 或 API 地址
 *   2) 静态 JSON：{ "version": "0.1.2", "notes": "...", "url": "安装包直链", "page": "发布页" }
 * 任何失败都抛出带原因的错，界面要能看懂，而不是静默变成"已是最新"。
 */

const path = require('path');
const download = require('./download');
const appinfo = require('./appinfo');

function parseVersion(text) {
  const match = String(text || '').match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return [0, 0, 0];
  return [Number(match[1]) || 0, Number(match[2]) || 0, Number(match[3]) || 0];
}

function compareVersion(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] > right[i]) return 1;
    if (left[i] < right[i]) return -1;
  }
  return 0;
}

// 把用户填的地址归一化成可直接请求的 URL
function resolveSource(source) {
  const raw = String(source || '').trim();
  if (!raw) {
    throw new Error('还没有配置更新源：请在「设置 → 关于」里填入 GitHub 仓库地址或静态 JSON 地址');
  }
  const gh = raw.match(/^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+)/i);
  if (gh) {
    const repo = gh[2].replace(/\.git$/i, '');
    return { kind: 'github', url: `https://api.github.com/repos/${gh[1]}/${repo}/releases/latest` };
  }
  if (/^https?:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/releases/i.test(raw)) {
    return { kind: 'github', url: raw };
  }
  if (!/^https?:\/\//i.test(raw)) {
    throw new Error(`更新源地址必须以 http:// 或 https:// 开头，当前是「${raw}」`);
  }
  return { kind: 'json', url: raw };
}

function pickAsset(assets = []) {
  const list = assets.filter((a) => a && (a.browser_download_url || a.url));
  const scored = [
    /setup\.exe$/i,
    /installer.*\.exe$/i,
    /\.exe$/i,
    /\.msi$/i,
    /\.zip$/i,
  ];
  for (const pattern of scored) {
    const hit = list.find((a) => pattern.test(a.name || ''));
    if (hit) return hit;
  }
  return null;
}

function normalizeGithub(data, url) {
  const version = String(data.tag_name || data.name || '').replace(/^v/i, '');
  if (!version) throw new Error(`GitHub 返回的内容里没有版本号（tag_name），地址：${url}`);
  const asset = pickAsset(data.assets || []);
  return {
    version,
    notes: String(data.body || '').slice(0, 4000),
    pageUrl: data.html_url || '',
    downloadUrl: asset ? asset.browser_download_url || asset.url : '',
    downloadName: asset ? asset.name : '',
    downloadSize: asset ? Number(asset.size) || 0 : 0,
    publishedAt: data.published_at || '',
  };
}

function normalizeJson(data, url) {
  const version = String(data.version || data.latest || data.tag || data.tag_name || '').replace(/^v/i, '');
  if (!version) {
    throw new Error(`更新源 JSON 里没有 version 字段，地址：${url}。期望格式：{"version":"0.1.2","url":"安装包直链"}`);
  }
  const downloadUrl = data.url || data.download || data.downloadUrl || data.browser_download_url || '';
  if (!downloadUrl) {
    throw new Error(`更新源 JSON 里没有安装包地址（url 字段），地址：${url}`);
  }
  let name = data.name || '';
  if (!name) {
    try {
      name = path.basename(new URL(downloadUrl).pathname) || `SSCL-${version}-setup.exe`;
    } catch (_) {
      name = `SSCL-${version}-setup.exe`;
    }
  }
  return {
    version,
    notes: String(data.notes || data.changelog || data.body || '').slice(0, 4000),
    pageUrl: data.page || data.html_url || '',
    downloadUrl,
    downloadName: name,
    downloadSize: Number(data.size) || 0,
    publishedAt: data.publishedAt || data.published_at || '',
  };
}

function isCertificateError(message) {
  return /certificate|CERT_|self[ -]?signed|unable to (get|verify)|UNABLE_TO_VERIFY/i.test(String(message || ''));
}

// 公司/校园网常见中间人证书：Node 只认自带根证书，会报 unable to verify。
// 这时改用 Electron 的 net.fetch（走系统证书库）再试一次。
async function fetchViaSystem(url) {
  const { net } = require('electron');
  if (!net || typeof net.fetch !== 'function') throw new Error('当前环境不支持系统证书请求');
  const res = await net.fetch(url, {
    headers: { 'User-Agent': appinfo.UA, Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchJsonWithFallback(url) {
  try {
    return await download.fetchJson(url);
  } catch (err) {
    if (!isCertificateError(err.message)) throw err;
    return fetchViaSystem(url);
  }
}

async function check(source) {
  const target = resolveSource(source);
  let data;
  try {
    data = await fetchJsonWithFallback(target.url);
  } catch (err) {
    throw new Error(`更新源请求失败：${err.message}（地址：${target.url}）`);
  }
  const info = target.kind === 'github' ? normalizeGithub(data, target.url) : normalizeJson(data, target.url);
  const current = appinfo.VERSION;
  const diff = compareVersion(info.version, current);
  return {
    ...info,
    current,
    hasUpdate: diff > 0,
    isNewerLocal: diff < 0,
    sourceUrl: target.url,
    kind: target.kind,
    checkedAt: Date.now(),
  };
}

async function downloadUpdate({ url, name, dir, onProgress }) {
  if (!url) throw new Error('这次检查结果里没有可下载的安装包地址');
  const safeName = String(name || '').replace(/[\\/:*?"<>|]/g, '_') || `SSCL-${Date.now()}.exe`;
  const dest = path.join(dir, safeName);
  const result = await download.downloadTo(url, dest, onProgress);
  return { path: dest, size: result.size };
}

module.exports = { check, resolveSource, compareVersion, downloadUpdate };
