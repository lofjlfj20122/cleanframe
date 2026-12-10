/**
 * 净帧 · 命令行小工具（不打开界面，直接下到本地目录）
 *
 * 用法：
 *   node scripts/cli.mjs <分享链接或整段文案> [输出目录]
 *   node scripts/cli.mjs "https://v.douyin.com/xxxx/" D:\videos
 */

import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';
import {
  UA_IPHONE,
  UA_DESKTOP,
  extractLinks,
  awemeIdFromUrl,
  isAwemeId,
  parseShareHtml,
  normalizeItem,
  safeFilename,
  formatBytes,
  formatDuration,
  formatCount,
} from '../web/core.mjs';

const input = process.argv[2];
const outDir = path.resolve(process.argv[3] || path.join(process.cwd(), 'downloads'));
if (!input) {
  console.log(`
  用法：node scripts/cli.mjs <分享链接或整段分享文案> [输出目录]

  例子：
    node scripts/cli.mjs "https://v.douyin.com/xxxxxx/"
    node scripts/cli.mjs "3.21 复制打开抖音… https://v.douyin.com/xxxxxx/" D:\\videos
`);
  process.exit(1);
}

const agent = new https.Agent({ keepAlive: true });

function get(url, { headers = {}, redirect = 'manual' } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.request(
      {
        hostname: u.hostname,
        path: u.pathname + u.search,
        headers,
        agent: u.protocol === 'https:' ? agent : undefined,
      },
      resolve,
    );
    req.setTimeout(20000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function text(res) {
  const bufs = [];
  for await (const c of res) bufs.push(c);
  return Buffer.concat(bufs).toString('utf8');
}

async function ttwid() {
  const body = JSON.stringify({
    region: 'cn', aid: 1768, needFid: false, service: 'www.ixigua.com',
    union: true, cbUrlProtocol: 'https', migrate_info: { ticket: '', source: 'node' },
  });
  const res = await new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: 'ttwid.bytedance.com',
        path: '/ttwid/union/register/',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        agent,
      },
      resolve,
    );
    req.on('error', reject);
    req.end(body);
  });
  res.resume();
  return ((res.headers['set-cookie'] || []).join(';').match(/ttwid=([^;]+)/) || [])[1] || '';
}

/* ------------------------------------------------------------------ */

const t0 = Date.now();
const links = extractLinks(input);
const pure = isAwemeId(input.trim());
if (!links.length && !pure) {
  console.error('  ✗ 没找到抖音链接');
  process.exit(1);
}

console.log('  净帧 · 命令行\n  ─────────────────────────────');

const cookie = await ttwid();
let awemeId = pure ? input.trim() : '';

if (!awemeId) {
  const res = await get(links[0], { headers: { 'User-Agent': UA_IPHONE, Cookie: `ttwid=${cookie}` } });
  res.resume();
  const loc = res.headers.location || '';
  awemeId = awemeIdFromUrl(loc);
}

const kinds = ['video', 'note'];
let item = null;
for (const kind of kinds) {
  const res = await get(`https://www.iesdouyin.com/share/${kind}/${awemeId}/`, {
    headers: { 'User-Agent': UA_IPHONE, Cookie: `ttwid=${cookie}`, Referer: 'https://www.douyin.com/' },
  });
  const html = await text(res);
  const parsed = parseShareHtml(html);
  if (parsed.ok) {
    item = normalizeItem(parsed.items[0]);
    break;
  }
}
if (!item) {
  console.error('  ✗ 解析失败，请确认作品是公开的');
  process.exit(1);
}

console.log(`  ${item.author.nickname}  ${formatDuration(item.durationSec)}  ${item.width}×${item.height}`);
console.log(`  ${item.desc.slice(0, 60)}`);
console.log(`  赞 ${formatCount(item.stats.digg)}  评论 ${formatCount(item.stats.comment)}  收藏 ${formatCount(item.stats.collect)}`);
console.log('  ─────────────────────────────');

fs.mkdirSync(outDir, { recursive: true });

async function download(url, name) {
  const target = path.join(outDir, name);
  const res = await get(url, {
    headers: {
      'User-Agent': UA_IPHONE,
      Referer: 'https://www.douyin.com/',
    },
  });
  if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
    res.resume();
    return download(res.headers.location, name);
  }
  if (res.statusCode !== 200) {
    res.resume();
    throw new Error('HTTP ' + res.statusCode);
  }
  const total = Number(res.headers['content-length'] || 0);
  let done = 0;
  let last = 0;
  const file = fs.createWriteStream(target);
  res.on('data', (c) => {
    done += c.length;
    const now = Date.now();
    if (now - last < 200) return;
    last = now;
    const pct = total ? Math.floor((done / total) * 100) + '%' : formatBytes(done);
    process.stdout.write(`\r  下载 ${pct}   ${formatBytes(done)} / ${total ? formatBytes(total) : '?'}          `);
  });
  res.pipe(file);
  await new Promise((resolve, reject) => {
    file.on('finish', resolve);
    file.on('error', reject);
    res.on('error', reject);
  });
  process.stdout.write(`\r  ✔ ${name}  ${formatBytes(done)}            \n`);
  return target;
}

if (item.type === 'video') {
  await download(item.video.cleanUrl, safeFilename(item.desc, item.awemeId, '.mp4'));
} else {
  for (let i = 0; i < item.images.length; i += 1) {
    await download(item.images[i].url, safeFilename(item.desc, item.awemeId, '.jpg', i));
  }
}

console.log(`  ─────────────────────────────`);
console.log(`  完成，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s，保存在 ${outDir}`);
