/**
 * ui-review.mjs — 实跑新界面，多主题多尺寸截图 + 交互回归
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { readEntries, readEntryData } from '../../scripts/zipkit.mjs';
import { parseViaNetwork } from './parse-helper.mjs';
import * as core from '../../web/core.mjs';

const require = createRequire(import.meta.url);
const OUT = 'E:/deepseek/cleanframe/tmp/ui';
fs.mkdirSync(OUT, { recursive: true });

const APK = 'E:/deepseek/cleanframe/apk/净帧-1.0.0.apk';
const buf = fs.readFileSync(APK);
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'ui0123456789abcdef';
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};
const ALLOWED = /(^|\.)(douyin\.com|iesdouyin\.com|snssdk\.com|douyinvod\.com|douyinpic\.com|byteimg\.com)$/i;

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
  if (!u.pathname.startsWith('/' + TOKEN + '/')) {
    res.writeHead(403).end('{}');
    return;
  }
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
      res.writeHead(403).end('bad');
      return;
    }
    if (!ALLOWED.test(host)) {
      res.writeHead(403).end('bad');
      return;
    }
    proxyStream(target, req, res);
    return;
  }

  const name = rest === '' ? 'index.html' : rest;
  const data = asset(name);
  if (!data) {
    res.writeHead(404).end('not found: ' + name);
    return;
  }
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
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-ui',
  args: ['--no-sandbox', '--hide-scrollbars'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});

const page = await browser.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
page.on('console', (m) => {
  if (m.type() === 'error' && !/douyinpic|byteimg/.test(m.text())) problems.push('console: ' + m.text().slice(0, 140));
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(name) {
  await page.screenshot({ path: path.join(OUT, name) });
  console.log('  shot', name);
}

await page.goto(pageUrl, { waitUntil: 'networkidle2' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle2' });
await sleep(600);

// 三种主题的空状态
for (const mode of ['light', 'dark', 'black']) {
  await page.evaluate((m) => {
    document.documentElement.setAttribute('data-theme', m);
  }, mode);
  await sleep(250);
  await shot(`empty-${mode}.png`);
}

// 设置面板
await page.evaluate(() => {
  document.documentElement.setAttribute('data-theme', 'light');
  localStorage.setItem('cf.theme', 'light');
});
await page.click('#settingsBtn');
await sleep(400);
await shot('settings-light.png');
await page.evaluate(() => {
  document.documentElement.setAttribute('data-theme', 'black');
});
await sleep(250);
await shot('settings-black.png');
await page.click('#closeSettings');
await page.evaluate(() => {
  document.documentElement.setAttribute('data-theme', 'light');
  localStorage.setItem('cf.theme', 'light');
});
await sleep(200);

// 解析
await page.evaluate(() => {
  document.querySelector('#linkInput').value = 'https://www.douyin.com/video/7717185394551355385';
});
await page.click('#parseBtn');
await page.waitForFunction(() => !!document.querySelector('.result .result-title'), { timeout: 45000 });
await page.waitForFunction(
  () => {
    const v = document.querySelector('video.player');
    return v && v.readyState >= 1;
  },
  { timeout: 40000 },
);
await sleep(900);

await shot('result-light.png');
await page.evaluate(() => window.scrollTo(0, 260));
await sleep(300);
await shot('result-light-scrolled.png');

await page.evaluate(() => {
  document.documentElement.setAttribute('data-theme', 'dark');
});
await sleep(500);
await shot('result-dark.png');

await page.evaluate(() => {
  document.documentElement.setAttribute('data-theme', 'black');
});
await sleep(400);
await shot('result-black.png');

// 交互回归：切清晰度、复制、历史
await page.evaluate(() => {
  document.documentElement.setAttribute('data-theme', 'light');
});
const segs = await page.$$('.seg button');
if (segs[1]) {
  await segs[1].click();
  await sleep(700);
}
const state1 = await page.evaluate(() => ({
  pressed: [...document.querySelectorAll('.seg button')].map((b) => b.getAttribute('aria-pressed')),
  src: (document.querySelector('video.player') || {}).src || '',
  history: document.querySelectorAll('#historyList li').length,
  title: (document.querySelector('.result-title') || {}).textContent || '',
}));
console.log('  交互:', JSON.stringify(state1));

// 窄屏 & 宽屏
await page.setViewport({ width: 320, height: 720, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await sleep(400);
await shot('narrow-320.png');
await page.setViewport({ width: 768, height: 900, deviceScaleFactor: 2 });
await sleep(400);
await shot('wide-768.png');

const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
console.log('  横向溢出:', overflow);

await browser.close();
server.close();

console.log('\n  控制台问题:', problems.length ? problems : '无');
process.exit(problems.length || overflow ? 1 : 0);
