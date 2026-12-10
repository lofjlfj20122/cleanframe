/**
 * docs.mjs — 生成 README 用的界面截图
 *
 * 直接服务 web/ 目录（不读 APK），保证截图反映最新源码。
 * 结果页用真实解析（会联网），失败就跳过并提示，不伪造数据。
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import * as core from '../../web/core.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = path.join(root, 'docs');
fs.mkdirSync(outDir, { recursive: true });
const webDir = path.join(root, 'web');

const UA_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/json; charset=utf-8',
};

/* ---- 极简解析：走与 server.mjs 相同的 core 逻辑 ---- */

let ttwidState = { v: '', at: 0 };

async function getTtwid(force = false) {
  const now = Date.now();
  if (!force && ttwidState.v && now - ttwidState.at < 30 * 60 * 1000) return ttwidState.v;
  try {
    const r = await fetch('https://ttwid.bytedance.com/ttwid/union/register/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        region: 'cn',
        aid: 6383,
        needFid: false,
        service: 'www.douyin.com',
        union: true,
        cbUrlProtocol: 'https',
        migrate_info: { ticket: '', source: 'node' },
      }),
    });
    const cookies = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    const t = (cookies.join(';').match(/ttwid=([^;]+)/) || [])[1] || '';
    ttwidState = { v: t, at: now };
    return t;
  } catch {
    return '';
  }
}

async function followShort(link) {
  let cur = link;
  for (let i = 0; i < 6; i += 1) {
    const id = core.awemeIdFromUrl(cur) || core.kuaishouIdFromUrl(cur);
    if (id) return { id, url: cur };
    const r = await fetch(cur, { redirect: 'manual', headers: { 'User-Agent': UA_IPHONE } });
    const loc = r.headers.get('location');
    r.body?.cancel?.();
    if (!loc) return { id: core.awemeIdFromUrl(cur) || core.kuaishouIdFromUrl(cur), url: cur };
    cur = new URL(loc, cur).toString();
  }
  return { id: '', url: cur };
}

async function parseDouyin(input) {
  const { id, url } = await followShort(core.extractLinks(input)[0] || input);
  const awemeId = id || core.awemeIdFromUrl(url);
  if (!awemeId) throw new Error('拿不到作品 id');
  const ttwid = await getTtwid();
  for (const kind of ['video', 'note', 'slides']) {
    const pageUrl = `https://www.iesdouyin.com/share/${kind}/${awemeId}/`;
    const r = await fetch(pageUrl, {
      headers: {
        'User-Agent': UA_IPHONE,
        Referer: 'https://www.douyin.com/',
        ...(ttwid ? { Cookie: `ttwid=${ttwid}` } : {}),
      },
    });
    const html = await r.text();
    const res = core.parseShareHtml(html);
    if (res.ok && res.items.length) return core.normalizeItem(res.items[0]);
  }
  throw new Error('分享页没有数据');
}

async function parseKuaishou(input) {
  const { url } = await followShort(core.extractLinks(input)[0] || input);
  const r = await fetch(url, { headers: { 'User-Agent': UA_IPHONE } });
  const html = await r.text();
  const res = core.parseKuaishouHtml(html);
  if (!res.ok) throw new Error('快手页面没有数据');
  return core.normalizeKuaishou(res.raw);
}

async function parse(body) {
  const { url } = JSON.parse(body);
  const links = core.extractLinks(url);
  const target = links[0] || url;
  const item = core.platformOf(target) === 'kuaishou' ? await parseKuaishou(target) : await parseDouyin(target);
  return { ok: true, item };
}

/* ---- 本地服务 ---- */

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/api/parse') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      try {
        const out = await parse(body);
        const json = Buffer.from(JSON.stringify(out));
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': json.length });
        res.end(json);
      } catch (e) {
        const json = Buffer.from(JSON.stringify({ ok: false, error: String(e.message || e) }));
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': json.length });
        res.end(json);
      }
    });
    return;
  }
  if (u.pathname === '/api/stream') return res.writeHead(404).end('');
  const name = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
  const file = path.join(webDir, name);
  if (!file.startsWith(webDir) || !fs.existsSync(file)) return res.writeHead(404).end('nf');
  const data = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(name)] || 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
  });
  res.end(data);
});

const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
const base = `http://127.0.0.1:${port}/`;

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: path.join(root, 'tmp', 'puppeteer-docs'),
  args: ['--no-sandbox', '--hide-scrollbars'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name) => {
  await page.screenshot({ path: path.join(outDir, name) });
  console.log('  ·', name);
};

const load = async (theme) => {
  await page.goto(base, { waitUntil: 'networkidle2' });
  await page.evaluate((t) => {
    localStorage.clear();
    localStorage.setItem('cf.theme', t);
    document.documentElement.setAttribute('data-theme', t);
  }, theme);
  await sleep(300);
};

/* 首页三主题 + 设置 */
for (const theme of ['light', 'dark', 'black']) {
  await load(theme);
  await shot(`shot-${theme}.png`);
}

await load('dark');
await page.click('#settingsBtn');
await sleep(500);
await shot('shot-settings.png');

/* 真实结果页 */
const CASES = [
  { file: 'shot-note.png', url: 'https://www.douyin.com/note/7680883233307342947', theme: 'light', label: '抖音图文' },
  { file: 'shot-kuaishou.png', url: 'https://v.kuaishou.com/q98sFt', theme: 'dark', label: '快手视频' },
];

for (const c of CASES) {
  await load(c.theme);
  const ok = await page.evaluate(async (url) => {
    const ta = document.querySelector('#linkInput');
    ta.value = url;
    document.querySelector('#parseBtn').click();
    return true;
  }, c.url);
  try {
    await page.waitForFunction(() => document.querySelectorAll('.result').length > 0, { timeout: 60000 });
    await sleep(2200);
    await shot(c.file);
    console.log('    ↳', c.label, '成功');
  } catch {
    console.log('    ↳', c.label, '解析失败，跳过');
  }
}

await browser.close();
server.close();
console.log('\n  截图已更新到 docs/\n');
