/**
 * ui-player.mjs — 全屏播放必须"接着放"，不能重新开始
 *
 * 回归的是这个 bug：卡片里播到一半点全屏，结果新开了一个 video 从头播，
 * 进度、暂停状态、选的清晰度全丢。
 *
 * 修法是把同一个 <video> 元素搬进全屏容器再搬回来。
 * 这里就验证：同一个元素、进度延续、退出后还在原来的位置。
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

const buf = fs.readFileSync(latestApk());
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'player1';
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
        : 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-store' });
  res.end(data);
});

const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
const pageUrl = `http://127.0.0.1:${port}/${TOKEN}/index.html`;

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-player',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
page.on('console', (m) => {
  if (m.type() === 'error' && !/douyinpic|byteimg|yximgs|kwimgs|ERR_|Failed to load resource/.test(m.text())) {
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
await sleep(300);

/* 解析一个真实视频作品 */
await page.evaluate(() => {
  document.querySelector('#linkInput').value = 'https://www.douyin.com/video/7665930064613199114';
});
await page.click('#parseBtn');
await page.waitForFunction(() => document.querySelectorAll('video.player').length > 0, { timeout: 60000 });
await sleep(1500);

/* 等元数据，然后播到 6 秒左右 */
const ready = await page.evaluate(async () => {
  const v = document.querySelector('video.player');
  if (!v) return { ok: false };
  for (let i = 0; i < 60 && v.readyState < 2; i += 1) await new Promise((r) => setTimeout(r, 200));
  return { ok: v.readyState >= 2, readyState: v.readyState, duration: v.duration };
});
check('视频元数据已就绪', ready.ok, `readyState=${ready.readyState} duration=${Math.round(ready.duration || 0)}s`);

const seeked = await page.evaluate(async () => {
  const v = document.querySelector('video.player');
  // 打个标记，之后用它确认还是同一个元素
  v.dataset.testTag = 'inline';
  v.currentTime = 6;
  await new Promise((r) => {
    const done = () => r();
    v.addEventListener('seeked', done, { once: true });
    setTimeout(done, 4000);
  });
  await v.play().catch(() => {});
  await new Promise((r) => setTimeout(r, 400));
  return { t: v.currentTime, tag: v.dataset.testTag, before: document.querySelectorAll('video').length };
});
check('已定位到 6 秒附近', seeked.t > 4, `currentTime=${seeked.t.toFixed(1)}`);

/* 点全屏 */
await page.evaluate(() => {
  const btns = [...document.querySelectorAll('.btn.btn-full')];
  btns[0].click();
});
await sleep(700);

const inFull = await page.evaluate(() => {
  const body = document.getElementById('playerBody');
  const v = body.querySelector('video');
  const root = document.getElementById('playerFull');
  return {
    open: !root.hidden,
    same: v ? v.dataset.testTag === 'inline' : false,
    t: v ? v.currentTime : -1,
    paused: v ? v.paused : true,
    total: document.querySelectorAll('video').length,
    inCard: document.querySelectorAll('.result video').length,
  };
});
check('全屏已打开', inFull.open);
check('全屏里是同一个 video 元素', inFull.same, inFull.same ? '同一个' : '被替换成新元素');
check('进度延续，没有从头开始', inFull.t > 4, `currentTime=${inFull.t.toFixed(1)}`);
check('播放没有中断', inFull.paused === false, inFull.paused ? '被暂停了' : '在播');
check('全程只有一个 video 元素', inFull.total === 1, `共 ${inFull.total} 个`);
await page.screenshot({ path: 'E:/deepseek/cleanframe/tmp/player-full.png' });

/* 再播一会儿，确认全屏里真的在走 */
await page.evaluate(async () => {
  await new Promise((r) => setTimeout(r, 1200));
});
const advanced = await page.evaluate(() => {
  const v = document.querySelector('#playerBody video');
  return { t: v.currentTime, paused: v.paused };
});
check('全屏内播放进度在前进', advanced.t > inFull.t, `${inFull.t.toFixed(1)} → ${advanced.t.toFixed(1)}`);

/* 退出全屏 */
await page.evaluate(() => document.getElementById('playerClose').click());
await sleep(600);

const after = await page.evaluate(() => {
  const card = document.querySelector('.result video');
  const root = document.getElementById('playerFull');
  return {
    hidden: root.hidden,
    backInCard: !!card,
    same: card ? card.dataset.testTag === 'inline' : false,
    t: card ? card.currentTime : -1,
    total: document.querySelectorAll('video').length,
    childOfBody: document.getElementById('playerBody').querySelectorAll('video').length,
  };
});
check('全屏已关闭', after.hidden);
check('视频回到了卡片里', after.backInCard);
check('还是同一个元素', after.same, after.same ? '同一个' : '换了元素');
check('退出后进度保留', after.t > advanced.t - 2, `currentTime=${after.t.toFixed(1)}`);
check('全屏容器已清空', after.childOfBody === 0, `残留 ${after.childOfBody} 个`);
check('仍然只有一个 video', after.total === 1, `共 ${after.total} 个`);

/* 原生全屏按钮应被隐藏 */
const cls = await page.$eval('video.player', (v) => v.getAttribute('controlsList') || '');
check('已隐藏失效的原生全屏按钮', cls.includes('nofullscreen'), cls || '(空)');

/* 双击也能进全屏 */
await page.evaluate(() => {
  const v = document.querySelector('.result video');
  v.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
});
await sleep(600);
const dbl = await page.evaluate(() => !document.getElementById('playerFull').hidden);
check('双击视频也能进入全屏', dbl);
await page.evaluate(() => document.getElementById('playerClose').click());
await sleep(500);

await browser.close();
server.close();
console.log('\n  控制台问题:', problems.length ? problems : '无');
console.log(fail === 0 && problems.length === 0 ? '\n  全部通过\n' : `\n  失败 ${fail} 项\n`);
process.exit(fail === 0 && problems.length === 0 ? 0 : 1);
