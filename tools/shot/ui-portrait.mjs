/**
 * ui-portrait.mjs — 竖屏视频在结果页里的显示比例
 *
 * 之前播放器固定 16:9，抖音竖屏视频（9:16）被压成中间一小块、两侧大片黑边。
 * 现在按视频真实比例显示：竖屏时高是宽的约 1.78 倍。
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { readEntries, readEntryData } from '../../scripts/zipkit.mjs';
import { latestApk } from './latest-apk.mjs';

const buf = fs.readFileSync(latestApk());
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'portrait1';
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};

/* 两个假作品：竖屏 9:16，横屏 16:9。用一张 svg 占位。 */
const svg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920"><rect width="1080" height="1920" fill="#334"/></svg>',
);
const makeItem = (w, h) => ({
  platform: 'douyin',
  awemeId: '7000000000000000' + (w === 1080 ? '11' : '12'),
  type: 'video',
  desc: w > h ? '横屏视频' : '竖屏视频',
  author: { nickname: '测试', uid: '', avatar: '' },
  cover: '',
  durationSec: 10,
  width: w,
  height: h,
  stats: { digg: 1, comment: 0, share: 0, collect: 0 },
  video: { uri: '', cleanUrl: 'http://127.0.0.1:PORT/v.mp4', watermarkUrl: '', fallbackUrl: '', ratios: [], qualityLabel: '1080P' },
  images: [],
  music: { url: '', title: '' },
});

let current = makeItem(1080, 1920);

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname.startsWith('/' + TOKEN + '/')) {
    const name = u.pathname.slice(TOKEN.length + 2) || 'index.html';
    if (name === 'api/parse') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const json = Buffer.from(JSON.stringify({ ok: true, item: current }));
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': json.length });
        res.end(json);
      });
      return;
    }
    if (name === 'v.mp4') {
      res.writeHead(404).end('no video');
      return;
    }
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
    return res.end(data);
  }
  res.writeHead(404).end('');
});

const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
const patch = (it) => {
  it.video.cleanUrl = it.video.cleanUrl.replace('PORT', String(port));
  return it;
};
current = patch(current);

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-portrait',
  args: ['--no-sandbox', '--hide-scrollbars'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const check = (n, ok, d) => {
  if (!ok) fail++;
  console.log(`  ${ok ? '✔' : '✘'} ${n}${d ? '  (' + d + ')' : ''}`);
};

async function parseOnce(item) {
  current = patch(item);
  await page.goto(`http://127.0.0.1:${port}/${TOKEN}/index.html`, { waitUntil: 'networkidle2' });
  await sleep(250);
  await page.evaluate(() => {
    document.querySelector('#linkInput').value = 'https://www.douyin.com/video/7000000000000000011';
    document.querySelector('#parseBtn').click();
  });
  await page.waitForFunction(() => document.querySelectorAll('.player').length > 0, { timeout: 8000 });
  await sleep(400);
  return page.evaluate(() => {
    const v = document.querySelector('.player');
    const r = v.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), cls: v.className, portrait: v.classList.contains('is-portrait') };
  });
}

/* 竖屏 */
const p = await parseOnce(makeItem(1080, 1920));
check('竖屏视频标了 is-portrait', p.portrait, p.cls);
check('竖屏高度是宽度的约 1.78 倍', p.h > p.w * 1.4, `${p.w}×${p.h}`);
await page.screenshot({ path: 'E:/deepseek/cleanframe/tmp/portrait-video.png' });

/* 横屏：仍用 16:9 铺满 */
const l = await parseOnce(makeItem(1920, 1080));
check('横屏视频不是 portrait', !l.portrait, l.cls);
check('横屏铺满宽度', l.w > 300, `${l.w}×${l.h}`);
await page.screenshot({ path: 'E:/deepseek/cleanframe/tmp/landscape-video.png' });

await browser.close();
server.close();
console.log('\n  页面错误:', problems.length ? problems : '无');
console.log(fail === 0 && problems.length === 0 ? '\n  全部通过\n' : `\n  失败 ${fail} 项\n`);
process.exit(fail === 0 && problems.length === 0 ? 0 : 1);
