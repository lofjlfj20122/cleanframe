/**
 * server.mjs — 本地解析服务（零第三方依赖，Node.js 18+）
 *
 * 能力：
 *   GET /                -> 前端页面（web/）
 *   POST /api/parse       -> 解析分享链接（支持粘贴整段分享文案）
 *   GET /api/stream?v=... -> 服务端中转下载，带 Content-Disposition，手机浏览器可直接「另存为」
 *   GET /api/health       -> 健康检查
 *
 * 设计要点：
 *   1. 不需要账号、不需要登录 cookie；缺 ttwid 时自动注册，缓存 30 分钟复用。
 *   2. 短链只取 302 的 Location，不整页拉取，省一次往返。
 *   3. 解析失败按「分享页 -> 换 UA 重试 -> 老接口」逐级降级，任何一级成功即返回。
 *   4. 下载默认走本地中转：避免手机浏览器把 aweme.snssdk.com 的重定向当成新页面而丢文件名。
 */

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  UA_IPHONE,
  UA_DESKTOP,
  extractLinks,
  platformOf,
  awemeIdFromUrl,
  awemeIdFromText,
  kuaishouIdFromUrl,
  isAwemeId,
  parseShareHtml,
  parseKuaishouHtml,
  normalizeItem,
  normalizeKuaishou,
  safeFilename,
  formatBytes,
} from '../web/core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** 静态资源目录：与前端共用同一份 web/，打包 APK 时也是从这里拷贝 */
const WEB_ROOT = path.join(__dirname, '..', 'web');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';

/* ------------------------------------------------------------------ */
/* 网络工具                                                            */
/* ------------------------------------------------------------------ */

const agent = new https.Agent({ keepAlive: true, maxSockets: 16, timeout: 20000 });

function fetchRaw(url, { method = 'GET', headers = {}, body = null, redirect = 'manual', signal, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      reject(new Error('bad-url'));
      return;
    }
    const lib = u.protocol === 'http:' ? http : https;
    const payload = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    const req = lib.request(
      {
        method,
        hostname: u.hostname,
        port: u.port || undefined,
        path: u.pathname + u.search,
        headers: payload ? { ...headers, 'Content-Length': payload.length } : headers,
        ...(u.protocol === 'https:' ? { agent } : {}),
      },
      (res) => resolve(res),
    );
    req.setTimeout(timeout, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (signal) signal.addEventListener('abort', () => req.destroy(new Error('aborted')), { once: true });
    if (payload) req.write(payload);
    req.end();
  });
}

async function readText(res, limit = 3 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res) {
    size += chunk.length;
    if (size > limit) break;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/* ------------------------------------------------------------------ */
/* ttwid（匿名访问凭证，自动注册 + 缓存）                               */
/* ------------------------------------------------------------------ */

const ttwidState = { value: '', at: 0 };
const TTWID_TTL = 30 * 60 * 1000;

async function getTtwid(force = false) {
  const now = Date.now();
  if (!force && ttwidState.value && now - ttwidState.at < TTWID_TTL) return ttwidState.value;
  try {
    const body = JSON.stringify({
      region: 'cn',
      // 必须是抖音网页版的 aid / service。写成 1768 + www.ixigua.com（西瓜）
      // 拿到的 ttwid 访问抖音分享页时不会返回 videoInfoRes，看起来像"接口挂了"
      aid: 6383,
      needFid: false,
      service: 'www.douyin.com',
      union: true,
      cbUrlProtocol: 'https',
      migrate_info: { ticket: '', source: 'node' },
    });
    const res = await fetchRaw('https://ttwid.bytedance.com/ttwid/union/register/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      timeout: 8000,
    });
    const cookies = res.headers['set-cookie'] || [];
    const ttwid = (cookies.join(';').match(/ttwid=([^;]+)/) || [])[1] || '';
    res.resume();
    if (ttwid) {
      ttwidState.value = ttwid;
      ttwidState.at = now;
      return ttwid;
    }
  } catch {
    /* 网络异常时退回无 cookie 模式 */
  }
  return '';
}

/* ------------------------------------------------------------------ */
/* 解析流程                                                            */
/* ------------------------------------------------------------------ */

/** 短链 -> 作品 id（只取 302 头，最多跟 3 跳） */
async function resolveShortLink(url, ttwid) {
  let current = url;
  const chain = [];
  for (let i = 0; i < 4; i += 1) {
    const id = awemeIdFromUrl(current);
    if (id) return { id, finalUrl: current, chain };
    const res = await fetchRaw(current, {
      redirect: 'manual',
      timeout: 9000,
      headers: {
        'User-Agent': UA_IPHONE,
        'Accept-Language': 'zh-CN,zh;q=0.9',
        ...(ttwid ? { Cookie: `ttwid=${ttwid}` } : {}),
      },
    });
    res.resume();
    const location = res.headers.location;
    if (res.statusCode >= 300 && res.statusCode < 400 && location) {
      const next = new URL(location, current).toString();
      chain.push({ status: res.statusCode, url: next });
      current = next;
      continue;
    }
    break;
  }
  return { id: awemeIdFromUrl(current), finalUrl: current, chain };
}

/** 拉分享页并解析出 item（自动跟最多 3 次跳转） */
async function fetchItemByAwemeId(awemeId, kind, { ttwid = '', ua = UA_IPHONE } = {}) {
  let url = `https://www.iesdouyin.com/share/${kind}/${awemeId}/`;
  let res = null;
  for (let hop = 0; hop < 4; hop += 1) {
    res = await fetchRaw(url, {
      redirect: 'manual',
      timeout: 12000,
      headers: {
        'User-Agent': ua,
        'Accept-Language': 'zh-CN,zh;q=0.9',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Referer: 'https://www.douyin.com/',
        ...(ttwid ? { Cookie: `ttwid=${ttwid}` } : {}),
      },
    });
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      url = new URL(res.headers.location, url).toString();
      continue;
    }
    break;
  }
  if (res.statusCode !== 200) {
    res.resume();
    throw new Error('share-http-' + res.statusCode);
  }
  const html = await readText(res);
  const parsed = parseShareHtml(html);
  return { parsed, bytes: Buffer.byteLength(html) };
}

/** 快手：短链跳一次拿到 /fw/photo/<id> 页面，再从页面里取直链 */
async function parseKuaishou(input, shareUrl, timings) {
  const t1 = Date.now();
  let pageUrl = shareUrl;
  const res = await fetchRaw(shareUrl, {
    redirect: 'manual',
    timeout: 12000,
    headers: { 'User-Agent': UA_IPHONE, 'Accept-Language': 'zh-CN,zh;q=0.9' },
  });
  const location = res.headers.location;
  res.resume();
  if (location) pageUrl = new URL(location, shareUrl).toString();
  timings.redirect = Date.now() - t1;

  const t2 = Date.now();
  const page = await fetchRaw(pageUrl, {
    redirect: 'follow',
    timeout: 15000,
    headers: {
      'User-Agent': UA_IPHONE,
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Referer: 'https://www.kuaishou.com/',
    },
  });
  if (page.statusCode !== 200) {
    page.resume();
    throw Object.assign(new Error('快手页面返回 ' + page.statusCode), { code: 'KS_HTTP' });
  }
  const html = await readText(page);
  timings.page = Date.now() - t2;

  const parsed = parseKuaishouHtml(html);
  if (!parsed.ok) throw Object.assign(new Error('快手页面里没有作品数据，可能已删除或仅自己可见'), { code: 'KS_PARSE' });

  const item = normalizeKuaishou(parsed.raw);
  if (!item || (!item.video.cleanUrl && !item.images.length)) {
    throw Object.assign(new Error('这个快手作品没有可直接下载的视频或图片'), { code: 'KS_EMPTY' });
  }
  return item;
}

async function parseShareUrl(input) {
  const t0 = Date.now();
  const timings = {};
  const text = String(input || '').trim();
  let awemeId = '';
  let shareUrl = '';

  if (isAwemeId(text)) {
    awemeId = text;
  } else {
    const links = extractLinks(text);
    shareUrl = links[0] || '';
    if (!shareUrl) {
      // 也可能是纯 douyin.com/video/123 形式但没有协议头
      awemeId = awemeIdFromText(text);
      if (!awemeId) throw Object.assign(new Error('没找到抖音或快手链接'), { code: 'NO_LINK' });
    }
  }

  const platform = shareUrl ? platformOf(shareUrl) : 'douyin';

  if (platform === 'kuaishou') {
    const item = await parseKuaishou(text, shareUrl, timings);
    return {
      ok: true,
      elapsedMs: Date.now() - t0,
      timings,
      platform: 'kuaishou',
      awemeId: item.awemeId,
      shareUrl,
      item,
    };
  }

  const ttwid = await getTtwid();
  timings.cookie = Date.now() - t0;

  if (!awemeId) {
    const t1 = Date.now();
    const resolved = await resolveShortLink(shareUrl, ttwid);
    timings.redirect = Date.now() - t1;
    awemeId = resolved.id;
    if (!awemeId) throw Object.assign(new Error('短链解析失败，可能链接已失效'), { code: 'SHORT_FAIL' });
  }

  let lastError = null;
  // 图文作品走 note/slides 页，视频走 video 页；任一条成功即返回
  const kinds = ['video', 'note', 'slides'];
  const attempts = [
    { ua: UA_IPHONE, ttwid },
    { ua: UA_IPHONE, ttwid: '' },
    { ua: UA_DESKTOP, ttwid },
  ];
  for (let i = 0; i < attempts.length; i += 1) {
    for (const kind of kinds) {
      const t2 = Date.now();
      try {
        const { parsed } = await fetchItemByAwemeId(awemeId, kind, attempts[i]);
        timings[kind + (i + 1)] = Date.now() - t2;
        if (parsed.ok && parsed.items.length) {
          const item = normalizeItem(parsed.items[0]);
          if (item) {
            return {
              ok: true,
              elapsedMs: Date.now() - t0,
              timings,
              platform: 'douyin',
              awemeId,
              shareUrl,
              item,
            };
          }
        }
        lastError = parsed.reason || 'empty';
      } catch (e) {
        timings[kind + (i + 1)] = Date.now() - t2;
        lastError = e.message;
      }
    }
    if (i === 0) await getTtwid(true); // 凭证可能过期，换一次再试
  }
  throw Object.assign(new Error('解析失败（' + lastError + '），请确认视频是公开的'), { code: 'PARSE_FAIL' });
}

/* ------------------------------------------------------------------ */
/* HTTP 工具                                                           */
/* ------------------------------------------------------------------ */

function json(res, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body-too-large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

function serveStatic(res, filePath) {
  fs.readFile(filePath, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': buf.length,
      // 本地开发时避免缓存踩坑；APK 内的资源由 WebView 直接从 assets 读，不受影响
      'Cache-Control': 'no-cache',
    });
    res.end(buf);
  });
}

/* ------------------------------------------------------------------ */
/* 下载中转                                                            */
/* ------------------------------------------------------------------ */

// 只放行各平台自己的 CDN，避免被当成开放代理
const ALLOWED =
  /(^|\.)(douyin|iesdouyin|douyinvod|snssdk|amemv|bytecdn|byteimg|douyinpic|douyinstatic|bytedance|ibb\.co|kuaishou|kuaishouapp|gifshow|kwimgs|yximgs|kwaicdn|chenzhongtech|kuaishouzt)\.(com|cn)$/i;

function checkTarget(u) {
  try {
    const url = new URL(u);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    return ALLOWED.test(url.hostname);
  } catch {
    return false;
  }
}

/** 跟随重定向拿到最终 CDN 地址 */
async function resolveFinal(url, referer, depth = 0) {
  if (depth > 5) return { finalUrl: url, status: 200 };
  const res = await fetchRaw(url, {
    redirect: 'manual',
    timeout: 12000,
    headers: {
      'User-Agent': UA_IPHONE,
      Referer: referer || 'https://www.douyin.com/',
      Accept: '*/*',
    },
  });
  const { statusCode } = res;
  if (statusCode >= 300 && statusCode < 400 && res.headers.location) {
    res.resume();
    const next = new URL(res.headers.location, url).toString();
    return resolveFinal(next, referer, depth + 1);
  }
  return { finalUrl: url, status: statusCode, res };
}

async function streamDownload(req, res, query) {
  const target = query.get('v') || '';
  const filename = (query.get('name') || 'douyin.mp4').replace(/[\\/:*?"<>|]/g, '_');
  const inline = query.get('inline') === '1';
  if (!checkTarget(target)) {
    json(res, 400, { ok: false, error: '不允许的地址' });
    return;
  }
  let head;
  try {
    head = await resolveFinal(target, 'https://www.douyin.com/');
  } catch (e) {
    json(res, 502, { ok: false, error: '目标无响应：' + e.message });
    return;
  }
  if (head.status !== 200 || !head.res) {
    if (head.res) head.res.resume();
    json(res, 502, { ok: false, error: '目标返回 ' + head.status });
    return;
  }
  const upstream = head.res;
  const total = Number(upstream.headers['content-length'] || 0);
  const type = upstream.headers['content-type'] || 'video/mp4';
  const headers = {
    'Content-Type': type,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
    'Accept-Ranges': upstream.headers['accept-ranges'] || 'bytes',
  };
  if (total) headers['Content-Length'] = String(total);
  res.writeHead(200, headers);
  // 进度日志（供 CLI 观察）
  let sent = 0;
  let lastLog = Date.now();
  upstream.on('data', (chunk) => {
    sent += chunk.length;
    if (Date.now() - lastLog > 800) {
      lastLog = Date.now();
      const pct = total ? ((sent / total) * 100).toFixed(0) + '%' : formatBytes(sent);
      process.stdout.write(`\r  下载中 ${filename} ${pct}      `);
    }
  });
  upstream.on('end', () => {
    if (total) process.stdout.write(`\r  已保存 ${filename} ${formatBytes(sent)}            \n`);
  });
  upstream.on('error', () => res.destroy());
  req.on('close', () => {
    if (!res.writableEnded) upstream.destroy();
  });
  upstream.pipe(res);
}

/* ------------------------------------------------------------------ */
/* 路由                                                                */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  try {
    if (p === '/api/health') {
      json(res, 200, { ok: true, name: '净帧 cleanframe', version: '1.0.0', time: new Date().toISOString() });
      return;
    }

    if (p === '/api/parse' && (req.method === 'POST' || req.method === 'GET')) {
      let input = url.searchParams.get('url') || '';
      if (req.method === 'POST') {
        const raw = await readBody(req);
        try {
          const body = JSON.parse(raw || '{}');
          input = body.url || body.text || body.link || input;
        } catch {
          input = raw;
        }
      }
      if (!String(input || '').trim()) {
        json(res, 400, { ok: false, code: 'EMPTY', error: '请先粘贴抖音分享链接' });
        return;
      }
      const result = await parseShareUrl(input);
      json(res, 200, result);
      return;
    }

    if (p === '/api/stream') {
      await streamDownload(req, res, url.searchParams);
      return;
    }

    // 静态资源
    const rel = p === '/' ? '/index.html' : p;
    const safeRel = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
    const filePath = path.join(WEB_ROOT, safeRel);
    if (!filePath.startsWith(WEB_ROOT)) {
      res.writeHead(403);
      res.end('403');
      return;
    }
    serveStatic(res, filePath);
  } catch (e) {
    if (!res.headersSent) json(res, 500, { ok: false, code: e.code || 'ERROR', error: e.message });
    else res.destroy();
  }
});

server.keepAliveTimeout = 65000;

server.listen(PORT, HOST, () => {
  const lan = Object.values(os_network()).flat();
  console.log('');
  console.log('  净帧 · 本地服务已启动');
  console.log('  ─────────────────────────────────');
  console.log(`  本机:   http://127.0.0.1:${PORT}`);
  for (const ip of lan) console.log(`  手机:   http://${ip}:${PORT}   (同一 Wi-Fi)`);
  console.log('  ─────────────────────────────────');
  console.log('  Ctrl+C 退出');
  console.log('');
});

function os_network() {
  const out = {};
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    out[name] = (list || []).filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address);
  }
  return out;
}
