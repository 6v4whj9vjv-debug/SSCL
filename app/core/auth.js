'use strict';

// 微软正版登录（OAuth 设备码 → Xbox Live → XSTS → Minecraft 服务）
const https = require('https');
const { URL } = require('url');

const CLIENT_ID = '00000000402b5328';
const SCOPE = 'service::user.auth.xboxlive.com::MBI_SSL';
const OAUTH_HOST = 'https://login.live.com';
const UA = require('./appinfo').UA;

function request(url, options = {}) {
  const { method = 'GET', headers = {}, body, timeout = 20000 } = options;
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = https.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || 443,
        path: `${target.pathname}${target.search}`,
        method,
        headers: { 'User-Agent': UA, Accept: 'application/json', ...headers },
        timeout,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch (_) {
            json = null;
          }
          resolve({ status: res.statusCode, json, text });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('网络请求超时')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function postForm(url, params) {
  return request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
}

function postJson(url, payload, headers = {}) {
  return request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  });
}

function oauthError(res, fallback) {
  const err = res.json || {};
  const code = err.error || '';
  const desc = err.error_description || '';
  const map = {
    authorization_declined: '你在微软登录页拒绝了授权',
    bad_verification_code: '登录代码无效，请重新获取',
    expired_token: '登录代码已过期，请重新获取',
    invalid_grant: '登录已过期，请重新登录',
    unauthorized_client: '客户端鉴权失败，请稍后再试',
  };
  const message = map[code] || desc || `微软登录失败（HTTP ${res.status}${code ? ` ${code}` : ''}）`;
  const e = new Error(message);
  e.code = code;
  return e;
}

async function startDeviceCode() {
  const res = await postForm(`${OAUTH_HOST}/oauth20_connect.srf`, {
    client_id: CLIENT_ID,
    scope: SCOPE,
    response_type: 'device_code',
  });
  if (!res.json || !res.json.user_code) throw oauthError(res, '无法获取设备代码');
  return {
    deviceCode: res.json.device_code,
    userCode: res.json.user_code,
    verificationUri: res.json.verification_uri || 'https://www.microsoft.com/link',
    expiresIn: res.json.expires_in || 900,
    interval: res.json.interval || 5,
    message: res.json.message || '',
  };
}

async function pollDeviceCode(deviceCode) {
  const res = await postForm(`${OAUTH_HOST}/oauth20_token.srf`, {
    client_id: CLIENT_ID,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    device_code: deviceCode,
    scope: SCOPE,
  });
  const code = (res.json && res.json.error) || '';
  if (code === 'authorization_pending') return { pending: true, interval: 5 };
  if (code === 'slow_down') return { pending: true, interval: 8 };
  if (code === 'expired_token' || code === 'code_expired') throw oauthError(res);
  if (!res.json || !res.json.access_token) throw oauthError(res);
  return {
    pending: false,
    accessToken: res.json.access_token,
    refreshToken: res.json.refresh_token,
  };
}

async function refreshMicrosoftToken(refreshToken) {
  const res = await postForm(`${OAUTH_HOST}/oauth20_token.srf`, {
    client_id: CLIENT_ID,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    scope: SCOPE,
  });
  if (!res.json || !res.json.access_token) throw oauthError(res);
  return {
    accessToken: res.json.access_token,
    refreshToken: res.json.refresh_token || refreshToken,
  };
}

async function authenticateXbox(msAccessToken) {
  const xbl = await postJson('https://user.auth.xboxlive.com/user/authenticate', {
    Properties: {
      AuthMethod: 'RPS',
      SiteName: 'user.auth.xboxlive.com',
      RpsTicket: `d=${msAccessToken}`,
    },
    RelyingParty: 'http://auth.xboxlive.com',
    TokenType: 'JWT',
  });
  if (!xbl.json || !xbl.json.Token) {
    const err = new Error('Xbox Live 认证失败，请稍后重试');
    err.code = 'xbl_failed';
    throw err;
  }
  const uhs = (xbl.json.DisplayClaims && xbl.json.DisplayClaims.xui && xbl.json.DisplayClaims.xui[0] && xbl.json.DisplayClaims.xui[0].uhs) || '';
  const xsts = await postJson('https://xsts.auth.xboxlive.com/xsts/authorize', {
    Properties: { SandboxId: 'RETAIL', UserTokens: [xbl.json.Token] },
    RelyingParty: 'rp://api.minecraftservices.com/',
    TokenType: 'JWT',
  });
  if (!xsts.json || !xsts.json.Token) {
    const xerr = xsts.json && xsts.json.XErr;
    const map = {
      2148916233: '该微软账号还没有创建 Xbox 账户，请先在 xbox.com 创建',
      2148916235: '该账号所在地区不支持 Xbox Live',
      2148916238: '未成年账号需要先加入微软家庭组',
      2148916227: '该微软账号已被封禁',
    };
    const err = new Error(map[xerr] || 'XSTS 授权失败，请稍后重试');
    err.code = String(xerr || 'xsts_failed');
    throw err;
  }
  return { uhs, xstsToken: xsts.json.Token };
}

async function loginWithXbox(uhs, xstsToken) {
  const res = await postJson('https://api.minecraftservices.com/authentication/login_with_xbox', {
    identityToken: `XBL3.0 x=${uhs};${xstsToken}`,
  });
  if (!res.json || !res.json.access_token) {
    const err = new Error('Minecraft 服务登录失败，请稍后重试');
    err.code = 'mc_login_failed';
    throw err;
  }
  return { accessToken: res.json.access_token, expiresIn: res.json.expires_in || 86400 };
}

async function fetchProfile(mcAccessToken) {
  const res = await request('https://api.minecraftservices.com/minecraft/profile', {
    headers: { Authorization: `Bearer ${mcAccessToken}` },
  });
  if (res.status === 404) {
    const err = new Error('该微软账号尚未拥有 Minecraft: Java 版');
    err.code = 'no_game';
    throw err;
  }
  if (!res.json || !res.json.id) {
    const err = new Error(`读取 Minecraft 档案失败（HTTP ${res.status}）`);
    err.code = 'profile_failed';
    throw err;
  }
  return res.json;
}

function pickSkin(profile) {
  const skins = (profile && profile.skins) || [];
  const active = skins.find((s) => s.state === 'ACTIVE') || skins[0];
  if (!active) return { url: '', variant: 'classic' };
  // 官方返回的贴图地址可能是 http，统一改 https 以符合渲染层 CSP
  const url = String(active.url || '').replace(/^http:\/\//i, 'https://');
  return { url, variant: String(active.variant || 'classic').toLowerCase() };
}

function pickCape(profile) {
  const capes = (profile && profile.capes) || [];
  const cape = capes.find((c) => c.state === 'ACTIVE') || capes[0];
  return cape ? String(cape.url || '').replace(/^http:\/\//i, 'https://') : '';
}

// 完整登录：设备码换到的 MS token → Minecraft 账号信息
async function loginWithMicrosoft(msAccessToken, refreshToken) {
  const { uhs, xstsToken } = await authenticateXbox(msAccessToken);
  const mc = await loginWithXbox(uhs, xstsToken);
  const profile = await fetchProfile(mc.accessToken);
  const skin = pickSkin(profile);
  return {
    accessToken: mc.accessToken,
    expiresAt: Date.now() + mc.expiresIn * 1000,
    refreshToken,
    xuid: uhs,
    name: profile.name,
    uuid: profile.id,
    skinUrl: skin.url,
    skinVariant: skin.variant,
    capeUrl: pickCape(profile),
  };
}

// 用保存的 refresh_token 换新的正版 token
async function refreshLogin(refreshToken) {
  const token = await refreshMicrosoftToken(refreshToken);
  return loginWithMicrosoft(token.accessToken, token.refreshToken);
}

// 上传本地皮肤到正版账号
async function uploadSkin(accessToken, pngBuffer, variant = 'classic') {
  const boundary = `----SSCLBoundary${Date.now().toString(16)}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="variant"\r\n\r\n${variant === 'slim' ? 'slim' : 'classic'}\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="skin.png"\r\nContent-Type: image/png\r\n\r\n`,
    'utf8',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const res = await request('https://api.minecraftservices.com/minecraft/profile/skins', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
    },
    body: Buffer.concat([head, pngBuffer, tail]),
  });
  if (res.status !== 200 && res.status !== 204) {
    const detail = (res.json && res.json.errorMessage) || '';
    throw new Error(detail || `皮肤上传失败（HTTP ${res.status}）`);
  }
  return true;
}

module.exports = {
  startDeviceCode,
  pollDeviceCode,
  loginWithMicrosoft,
  refreshLogin,
  fetchProfile,
  pickSkin,
  pickCape,
  uploadSkin,
};
