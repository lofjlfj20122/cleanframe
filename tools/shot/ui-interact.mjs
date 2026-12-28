/**
 * ui-interact.mjs — 交互回归：全屏预览、左右滑动、设置二级页、过渡动画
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
const OUT = 'E:/deepseek/cleanframe/tmp/interact';
fs.mkdirSync(OUT, { recursive: true });

const buf = fs.readFileSync(latestApk());
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'interact123';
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
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-interact',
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
const check = (name, ok, detail) => {
  if (!ok) fail++;
  console.log(`  ${ok ? '✔' : '✘'} ${name}${detail ? '  (' + detail + ')' : ''}`);
};

await page.goto(pageUrl, { waitUntil: 'networkidle2' });
await page.evaluate(() => {
  localStorage.clear();
  document.documentElement.setAttribute('data-theme', 'dark');
});
await sleep(400);

// 1. 设置二级页
await page.click('#settingsBtn');
await sleep(350);
let st = await page.evaluate(() => {
  const p = document.getElementById('settingsPage');
  return {
    open: !p.hidden,
    title: (document.querySelector('.page-title') || {}).textContent,
    choices: document.querySelectorAll('.choice[data-mode]').length,
    checked: [...document.querySelectorAll('.choice[data-mode]')].filter((b) => b.getAttribute('aria-checked') === 'true').length,
  };
});
check('设置以二级页打开', st.open && st.title === '设置', `${st.choices} 个外观选项`);
check('当前主题已勾选', st.checked === 1, `checked=${st.checked}`);
await page.screenshot({ path: path.join(OUT, 'settings-page.png') });

// 切主题
await page.evaluate(() => document.querySelector('.choice[data-mode="black"]').click());
await sleep(300);
st = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme }));
check('切换纯黑生效', st.theme === 'black', st.theme);
await page.evaluate(() => document.querySelector('.choice[data-mode="dark"]').click());
await sleep(200);

// 返回
await page.click('#settingsBack');
await sleep(350);
st = await page.evaluate(() => ({ closed: document.getElementById('settingsPage').hidden }));
check('返回后二级页关闭', st.closed);

// 2. 图集全屏预览
await page.evaluate(() => {
  document.querySelector('#linkInput').value = 'https://www.douyin.com/note/7680883233307342947';
});
await page.click('#parseBtn');
await page.waitForFunction(() => !!document.querySelector('.tile'), { timeout: 45000 });
await sleep(800);

await page.evaluate(() => document.querySelectorAll('.tile')[0].click());
await sleep(900);
st = await page.evaluate(() => {
  const imgs = [...document.querySelectorAll('.viewer-img')];
  const first = imgs[0];
  return {
    open: !document.getElementById('viewer').hidden,
    count: document.getElementById('viewerCount').textContent,
    src: first ? first.src.slice(0, 70) : '',
    loaded: first ? first.naturalWidth : 0,
  };
});
check('点图打开全屏预览', st.open, `${st.count} 页`);
check('预览图已加载', st.loaded > 0, `naturalWidth=${st.loaded}`);
await page.screenshot({ path: path.join(OUT, 'viewer-douyin.png') });

// 滑动切到下一张
const before = st.count;
await page.evaluate(() => {
  const stage = document.getElementById('viewerStage');
  const r = stage.getBoundingClientRect();
  const cx = Math.round(r.left + r.width / 2);
  const cy = Math.round(r.top + r.height / 2);
  const fire = (t, x) =>
    stage.dispatchEvent(new PointerEvent(t, { bubbles: true, clientX: x, clientY: cy, pointerId: 1, isPrimary: true }));
  fire('pointerdown', cx);
  fire('pointermove', cx - 70);
  fire('pointerup', cx - 190);
});
await sleep(600);
st = await page.evaluate(() => ({
  count: document.getElementById('viewerCount').textContent,
  tf: document.getElementById('viewerTrack').style.transform,
}));
check('左滑切到下一张', st.count !== before, `${before} -> ${st.count}`);

// 关闭
await page.click('#viewerClose');
await sleep(400);
st = await page.evaluate(() => ({ closed: document.getElementById('viewer').hidden }));
check('关闭全屏预览', st.closed);

// 3. 快手视频可播放
await page.evaluate(() => {
  document.querySelector('#linkInput').value = 'https://v.kuaishou.com/KTTQsD1F';
});
await page.click('#parseBtn');
await page.waitForFunction(() => !!document.querySelector('video.player'), { timeout: 45000 });
const ksOk = await page
  .waitForFunction(
    () => {
      const v = document.querySelector('video.player');
      return v && (v.readyState >= 1 || v.error) ? (v.error ? 'error' : 'ready') : null;
    },
    { timeout: 40000, polling: 300 },
  )
  .then((h) => h.jsonValue())
  .catch(() => 'timeout');
const ksInfo = await page.evaluate(() => {
  const v = document.querySelector('video.player');
  return { rs: v.readyState, dur: v.duration, err: v.error && v.error.code, src: v.currentSrc.slice(0, 80) };
});
check('快手视频可播放', ksOk === 'ready', JSON.stringify(ksInfo));
await page.screenshot({ path: path.join(OUT, 'kuaishou-video.png') });

await browser.close();
server.close();

console.log('\n  控制台问题:', problems.length ? problems : '无');
console.log(fail === 0 && problems.length === 0 ? '\n  全部通过\n' : `\n  失败 ${fail} 项\n`);
process.exit(fail === 0 && problems.length === 0 ? 0 : 1);
