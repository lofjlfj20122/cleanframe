/**
 * ui-anim.mjs — 验证查看器/播放器的动画与基本功能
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
const OUT = 'E:/deepseek/cleanframe/tmp/anim';
fs.mkdirSync(OUT, { recursive: true });

const buf = fs.readFileSync(latestApk());
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'anim123456';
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
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-anim',
  args: ['--no-sandbox', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required'],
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

/* ---------- 图片查看器 ---------- */
await page.evaluate(() => {
  document.querySelector('#linkInput').value = 'https://www.douyin.com/note/7680883233307342947';
});
await page.click('#parseBtn');
await page.waitForFunction(() => document.querySelectorAll('.tile').length > 0, { timeout: 45000 });
await sleep(900);

// 打开：应该有 is-opening -> is-open
await page.evaluate(() => document.querySelectorAll('.tile')[0].click());
await sleep(60);
let st = await page.evaluate(() => {
  const v = document.getElementById('viewer');
  const stage = document.getElementById('viewerStage');
  return {
    visible: !v.hidden,
    cls: v.className,
    transform: stage.style.transform,
    slides: document.querySelectorAll('.viewer-slide').length,
  };
});
check('打开有入场动画（先缩小再放大）', st.visible && st.slides > 0, `${st.slides} 张 slide, ${st.cls}`);
await sleep(420);
st = await page.evaluate(() => {
  const v = document.getElementById('viewer');
  const stage = document.getElementById('viewerStage');
  return { cls: v.className, transform: stage.style.transform, count: document.getElementById('viewerCount').textContent };
});
check('动画结束后完全展开', /is-open/.test(st.cls) && /scale\(1\)/.test(st.transform), `${st.count}`);
await page.screenshot({ path: path.join(OUT, 'viewer-open.png') });

// 拖拽跟手
await page.evaluate(() => {
  const stage = document.getElementById('viewerStage');
  const r = stage.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const fire = (type, x) =>
    stage.dispatchEvent(
      new PointerEvent(type, { bubbles: true, clientX: x, clientY: cy, pointerId: 1, isPrimary: true }),
    );
  fire('pointerdown', cx);
  fire('pointermove', cx - 60);
  fire('pointermove', cx - 120);
  fire('pointerup', cx - 200);
});
await sleep(500);
st = await page.evaluate(() => ({
  count: document.getElementById('viewerCount').textContent,
  tf: document.getElementById('viewerTrack').style.transform,
}));
check('跟手拖动后翻到第 2 张', st.count.startsWith('2'), `${st.count} | ${st.tf.slice(0, 40)}`);
await page.screenshot({ path: path.join(OUT, 'viewer-slide2.png') });

// 边界不循环
await page.evaluate(() => {
  const stage = document.getElementById('viewerStage');
  const r = stage.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const fire = (type, x) =>
    stage.dispatchEvent(
      new PointerEvent(type, { bubbles: true, clientX: x, clientY: cy, pointerId: 1, isPrimary: true }),
    );
  fire('pointerdown', cx);
  fire('pointermove', cx + 60);
  fire('pointerup', cx + 200);
});
await sleep(450);
st = await page.evaluate(() => ({ count: document.getElementById('viewerCount').textContent }));
check('向右滑回到第 1 张', st.count.startsWith('1'), st.count);

// 关闭：有收起动画
await page.click('#viewerClose');
await sleep(60);
st = await page.evaluate(() => ({ cls: document.getElementById('viewer').className, hidden: document.getElementById('viewer').hidden }));
check('关闭有收起动画', /is-closing/.test(st.cls) && !st.hidden, st.cls);
await sleep(400);
st = await page.evaluate(() => ({ hidden: document.getElementById('viewer').hidden }));
check('收起后完全隐藏', st.hidden);

/* ---------- 视频播放器 ---------- */
await page.evaluate(() => {
  document.querySelector('#linkInput').value = 'https://www.douyin.com/video/7665930064613199114';
});
await page.click('#parseBtn');
await page.waitForFunction(() => !!document.querySelector('video.player'), { timeout: 45000 });
await page.waitForFunction(
  () => {
    const v = document.querySelector('video.player');
    return v && v.readyState >= 1;
  },
  { timeout: 40000 },
);
await sleep(400);

st = await page.evaluate(() => ({ hasFullBtn: !!document.querySelector('.btn-full') }));
check('视频卡片有全屏按钮', st.hasFullBtn);
await page.screenshot({ path: path.join(OUT, 'video-card.png') });

await page.evaluate(() => document.querySelector('.btn-full').click());
await sleep(450);
st = await page.evaluate(() => {
  const p = document.getElementById('playerFull');
  const v = document.querySelector('#playerBody video');
  return {
    visible: !p.hidden,
    open: p.classList.contains('is-open'),
    rs: v ? v.readyState : -1,
    dur: v ? v.duration : 0,
    src: v ? v.currentSrc.slice(0, 60) : '',
  };
});
check('全屏播放器打开并加载', st.visible && st.open && st.rs >= 1, `readyState=${st.rs} duration=${st.dur}`);
await page.screenshot({ path: path.join(OUT, 'player-full.png') });

await page.click('#playerClose');
await sleep(400);
st = await page.evaluate(() => ({ hidden: document.getElementById('playerFull').hidden }));
check('播放器关闭', st.hidden);

await browser.close();
server.close();

console.log('\n  控制台问题:', problems.length ? problems : '无');
console.log(fail === 0 && problems.length === 0 ? '\n  全部通过\n' : `\n  失败 ${fail} 项\n`);
process.exit(fail === 0 && problems.length === 0 ? 0 : 1);
