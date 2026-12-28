/**
 * ui-zoom.mjs — 验证查看器缩放：双指缩放、双击缩放、放大后平移、切图重置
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
const OUT = 'E:/deepseek/cleanframe/tmp/zoom';
fs.mkdirSync(OUT, { recursive: true });

const buf = fs.readFileSync(latestApk());
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'zoom123456';
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};
const ALLOWED =
  /(^|\.)(douyin\.com|iesdouyin\.com|snssdk\.com|douyinvod\.com|douyinpic\.com|byteimg\.com|kuaishou\.com|gifshow\.com|kwimgs\.com|yximgs\.com|kwaicdn\.com|chenzhongtech\.com|kuaishouzt\.com)$/i;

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
        const h = { 'Content-Type': up.headers['content-type'] || 'application/octet-stream', 'Accept-Ranges': 'bytes' };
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
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-zoom',
  args: ['--no-sandbox', '--hide-scrollbars'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
page.on('console', (m) => {
  if (m.type() === 'error' && !/douyinpic|byteimg|yximgs|kwimgs/.test(m.text())) {
    problems.push('console: ' + m.text().slice(0, 120));
  }
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const check = (n, ok, d) => {
  if (!ok) fail++;
  console.log(`  ${ok ? '✔' : '✘'} ${n}${d ? '  (' + d + ')' : ''}`);
};

await page.goto(pageUrl, { waitUntil: 'networkidle2' });
await page.evaluate(() => {
  localStorage.clear();
  document.documentElement.setAttribute('data-theme', 'dark');
});
await sleep(400);

await page.evaluate(() => {
  document.querySelector('#linkInput').value = 'https://www.douyin.com/note/7680883233307342947';
});
await page.click('#parseBtn');
await page.waitForFunction(() => document.querySelectorAll('.tile').length > 0, { timeout: 45000 });
await sleep(800);

await page.evaluate(() => document.querySelectorAll('.tile')[0].click());
await sleep(700);

const readScale = () =>
  page.evaluate(() => {
    const imgs = document.querySelectorAll('.viewer-img');
    const img = imgs[document.getElementById('viewerCount').textContent.startsWith('2') ? 1 : 0];
    const m = (img && img.style.transform.match(/scale\(([\d.]+)\)/)) || [];
    return m[1] ? Number(m[1]) : 1;
  });

check('初始缩放为 1', (await readScale()) === 1);

// 双指放大
await page.evaluate(() => {
  const stage = document.getElementById('viewerStage');
  const r = stage.getBoundingClientRect();
  const cy = Math.round(r.top + r.height / 2);
  const cx = Math.round(r.left + r.width / 2);
  const fire = (t, id, x, y) =>
    stage.dispatchEvent(
      new PointerEvent(t, { bubbles: true, clientX: x, clientY: y, pointerId: id, isPrimary: id === 1 }),
    );
  fire('pointerdown', 1, cx - 60, cy);
  fire('pointerdown', 2, cx + 60, cy);
  fire('pointermove', 1, cx - 150, cy);
  fire('pointermove', 2, cx + 150, cy);
  fire('pointerup', 1, cx - 150, cy);
  fire('pointerup', 2, cx + 150, cy);
});
await sleep(400);
const s1 = await readScale();
check('双指放大生效', s1 > 1.5, `scale=${s1}`);
await page.screenshot({ path: path.join(OUT, 'zoomed.png') });

// 放大状态下拖动是平移，不翻页
const beforeCount = await page.evaluate(() => document.getElementById('viewerCount').textContent);
await page.evaluate(() => {
  const stage = document.getElementById('viewerStage');
  const r = stage.getBoundingClientRect();
  const cy = Math.round(r.top + r.height / 2);
  const cx = Math.round(r.left + r.width / 2);
  const fire = (t, x) =>
    stage.dispatchEvent(
      new PointerEvent(t, { bubbles: true, clientX: x, clientY: cy, pointerId: 1, isPrimary: true }),
    );
  fire('pointerdown', cx);
  fire('pointermove', cx - 90);
  fire('pointerup', cx - 160);
});
await sleep(400);
const afterCount = await page.evaluate(() => document.getElementById('viewerCount').textContent);
check('放大后拖动不翻页', beforeCount === afterCount, `${beforeCount} 保持不变`);

// 缩小回 1 以下应自动回弹
await page.evaluate(() => {
  const stage = document.getElementById('viewerStage');
  const r = stage.getBoundingClientRect();
  const cy = Math.round(r.top + r.height / 2);
  const cx = Math.round(r.left + r.width / 2);
  const fire = (t, id, x, y) =>
    stage.dispatchEvent(
      new PointerEvent(t, { bubbles: true, clientX: x, clientY: y, pointerId: id, isPrimary: id === 1 }),
    );
  fire('pointerdown', 1, cx - 200, cy);
  fire('pointerdown', 2, cx + 200, cy);
  fire('pointermove', 1, cx - 30, cy);
  fire('pointermove', 2, cx + 30, cy);
  fire('pointerup', 1, cx - 30, cy);
  fire('pointerup', 2, cx + 30, cy);
});
await sleep(450);
const s2 = await readScale();
check('缩小到 1 以下自动回弹', s2 === 1, `scale=${s2}`);

// 双击放大
await page.evaluate(() => {
  const stage = document.getElementById('viewerStage');
  const r = stage.getBoundingClientRect();
  const cy = Math.round(r.top + r.height / 2);
  const cx = Math.round(r.left + r.width / 2);
  const fire = (t) =>
    stage.dispatchEvent(
      new PointerEvent(t, { bubbles: true, clientX: cx, clientY: cy, pointerId: 1, isPrimary: true }),
    );
  fire('pointerdown');
  fire('pointerup');
  fire('pointerdown');
  fire('pointerup');
});
await sleep(450);
const s3 = await readScale();
check('双击放大', s3 > 2, `scale=${s3}`);

// 双击还原
await page.evaluate(() => {
  const stage = document.getElementById('viewerStage');
  const r = stage.getBoundingClientRect();
  const cy = Math.round(r.top + r.height / 2);
  const cx = Math.round(r.left + r.width / 2);
  const fire = (t) =>
    stage.dispatchEvent(
      new PointerEvent(t, { bubbles: true, clientX: cx, clientY: cy, pointerId: 1, isPrimary: true }),
    );
  fire('pointerdown');
  fire('pointerup');
  fire('pointerdown');
  fire('pointerup');
});
await sleep(500);
const s4 = await readScale();
check('再次双击还原', s4 === 1, `scale=${s4}`);

// 切图后缩放重置
await page.evaluate(() => {
  const stage = document.getElementById('viewerStage');
  const r = stage.getBoundingClientRect();
  const cy = Math.round(r.top + r.height / 2);
  const cx = Math.round(r.left + r.width / 2);
  const fire = (t) =>
    stage.dispatchEvent(
      new PointerEvent(t, { bubbles: true, clientX: cx, clientY: cy, pointerId: 1, isPrimary: true }),
    );
  fire('pointerdown');
  fire('pointerup');
  fire('pointerdown');
  fire('pointerup');
});
await sleep(400);
await page.evaluate(() => {
  const stage = document.getElementById('viewerStage');
  const r = stage.getBoundingClientRect();
  const cy = Math.round(r.top + r.height / 2);
  const cx = Math.round(r.left + r.width / 2);
  const fire = (t, x) =>
    stage.dispatchEvent(
      new PointerEvent(t, { bubbles: true, clientX: x, clientY: cy, pointerId: 1, isPrimary: true }),
    );
  fire('pointerdown', cx + 150);
  fire('pointerup', cx - 60);
});
await sleep(500);
const after = await page.evaluate(() => ({
  count: document.getElementById('viewerCount').textContent,
  scale: (() => {
    const imgs = document.querySelectorAll('.viewer-img');
    const img = imgs[1];
    const m = (img && img.style.transform.match(/scale\(([\d.]+)\)/)) || [];
    return m[1] ? Number(m[1]) : 1;
  })(),
}));
check('切图后缩放重置为 1', after.scale === 1, `${after.count} scale=${after.scale}`);

await browser.close();
server.close();
console.log('\n  控制台问题:', problems.length ? problems : '无');
console.log(fail === 0 && problems.length === 0 ? '\n  全部通过\n' : `\n  失败 ${fail} 项\n`);
process.exit(fail === 0 && problems.length === 0 ? 0 : 1);
