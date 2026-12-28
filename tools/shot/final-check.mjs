/**
 * final-check.mjs — 最终验收：真实页面 + 抖音/快手三条链路 + 四主题截图
 */
import puppeteer from 'puppeteer-core';
import { latestApk } from './latest-apk.mjs';

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { readEntries, readEntryData } from '../../scripts/zipkit.mjs';
import { parseViaNetwork } from './parse-helper.mjs';
import * as core from '../../web/core.mjs';

const require = createRequire(import.meta.url);
const OUT = 'E:/deepseek/cleanframe/tmp/final';
fs.mkdirSync(OUT, { recursive: true });

const buf = fs.readFileSync(latestApk());
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'final56789abc';
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};
const ALLOWED =
  /(^|\.)(douyin\.com|iesdouyin\.com|snssdk\.com|douyinvod\.com|douyinpic\.com|byteimg\.com|kuaishou\.com|gifshow\.com|kwimgs\.com|yximgs\.com|kwaicdn\.com|chenzhongtech\.com)$/i;

function proxyStream(target, req, res) {
  const follow = (url, hops = 0) => {
    const lib = url.startsWith('https') ? require('node:https') : require('node:http');
    const rq = lib.request(
      url,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
          Referer: 'https://www.douyin.com/',
          ...(req.headers.range ? { Range: req.headers.range } : {}),
        },
      },
      (up) => {
        if (up.statusCode >= 300 && up.statusCode < 400 && up.headers.location && hops < 5) {
          up.resume();
          follow(new URL(up.headers.location, url).toString(), hops + 1);
          return;
        }
        const h = { 'Content-Type': up.headers['content-type'] || 'video/mp4', 'Accept-Ranges': 'bytes' };
        if (up.headers['content-length']) h['Content-Length'] = up.headers['content-length'];
        if (up.headers['content-range']) h['Content-Range'] = up.headers['content-range'];
        res.writeHead(up.statusCode, h);
        up.pipe(res);
      },
    );
    rq.on('error', () => {
      try {
        res.destroy();
      } catch {}
    });
    rq.end();
  };
  follow(target);
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (!u.pathname.startsWith('/' + TOKEN + '/')) return res.writeHead(403).end('{}');
  const rest = u.pathname.slice(TOKEN.length + 2);

  if (rest === 'api/parse') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      try {
        const out = await parseViaNetwork(core, body);
        const json = Buffer.from(JSON.stringify(out));
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': json.length });
        res.end(json);
      } catch (e) {
        const json = Buffer.from(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': json.length });
        res.end(json);
      }
    });
    return;
  }
  if (rest === 'api/stream') {
    const target = u.searchParams.get('v');
    let host = '';
    try {
      host = new URL(target).hostname;
    } catch {
      return res.writeHead(403).end('bad');
    }
    if (!ALLOWED.test(host)) return res.writeHead(403).end('bad');
    proxyStream(target, req, res);
    return;
  }
  const name = rest === '' ? 'index.html' : rest;
  const data = asset(name);
  if (!data) return res.writeHead(404).end('nf');
  const type = name.endsWith('.js')
    ? 'application/javascript'
    : name.endsWith('.css')
      ? 'text/css'
      : name.endsWith('.html')
        ? 'text/html'
        : name.endsWith('.svg')
          ? 'image/svg+xml'
          : 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-store' });
  res.end(data);
});

const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
const pageUrl = `http://127.0.0.1:${port}/${TOKEN}/index.html`;

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-final',
  args: ['--no-sandbox', '--hide-scrollbars'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
page.on('console', (m) => {
  if (m.type() === 'error' && !/douyinpic|byteimg|kwimgs/.test(m.text())) problems.push('console: ' + m.text().slice(0, 120));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await page.goto(pageUrl, { waitUntil: 'networkidle2' });
await page.evaluate(() => localStorage.clear());
await sleep(400);

// 四主题空态
for (const mode of ['light', 'dark', 'black']) {
  await page.evaluate((m) => document.documentElement.setAttribute('data-theme', m), mode);
  await sleep(250);
  await page.screenshot({ path: path.join(OUT, `empty-${mode}.png`) });
}

await page.evaluate(() => {
  document.documentElement.setAttribute('data-theme', 'dark');
});
await sleep(200);

const cases = [
  { name: '抖音视频', url: 'https://www.douyin.com/video/7665930064613199114', expectType: 'video', tag: 'douyin' },
  { name: '抖音图文', url: 'https://www.douyin.com/note/7680883233307342947', expectType: 'images', tag: 'note' },
  { name: '快手视频', url: 'https://v.kuaishou.com/q98sFt', expectType: 'video', tag: 'kuaishou' },
  {
    name: '快手图集',
    url: 'https://c.kuaishou.com/fw/photo/3xn9yueguabs5ue?photoId=3xn9yueguabs5ue&subBiz=PHOTO',
    expectType: 'images',
    tag: 'ks-atlas',
  },
];

let fail = 0;
for (const c of cases) {
  await page.evaluate((u) => {
    document.querySelector('#linkInput').value = u;
  }, c.url);
  await page.click('#parseBtn');
  await page.waitForFunction(() => !!document.querySelector('.result .result-title'), { timeout: 45000 });
  await sleep(1500);

  const got = await page.evaluate(() => ({
    player: !!document.querySelector('video.player'),
    tiles: document.querySelectorAll('.tile').length,
    by: (document.querySelector('.result-by') || {}).textContent || '',
    buttons: [...document.querySelectorAll('.actions .btn')].map((b) => b.textContent.trim()),
    ready: (() => {
      const v = document.querySelector('video.player');
      return v ? v.readyState : -1;
    })(),
  }));

  const ok = c.expectType === 'video' ? got.player : got.tiles > 0;
  console.log(`  ${ok ? '✔' : '✘'} ${c.name}: 播放器=${got.player} 图格=${got.tiles} ready=${got.ready}`);
  console.log(`     作者行: ${got.by.trim()}`);
  console.log(`     按钮: ${got.buttons.join(' / ')}`);
  if (!ok) fail++;

  await page.screenshot({ path: path.join(OUT, `result-${c.tag}.png`) });
}

// 窄屏
await page.setViewport({ width: 320, height: 720, deviceScaleFactor: 2, isMobile: true });
await sleep(400);
await page.screenshot({ path: path.join(OUT, 'narrow.png') });
const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);

await browser.close();
server.close();

console.log('\n  横向溢出:', overflow);
console.log('  控制台问题:', problems.length ? problems : '无');
process.exit(fail || overflow || problems.length ? 1 : 0);
