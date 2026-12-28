/**
 * measure-viewer.mjs — 量查看器布局：底部按钮有没有被裁掉
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { readEntries, readEntryData } from '../../scripts/zipkit.mjs';
import { latestApk } from './latest-apk.mjs';

const APK = latestApk();
console.log('APK:', APK);
const buf = fs.readFileSync(APK);
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'mv1';
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};
/* 一张纯色占位图，避免网络 */
const svg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1440"><rect width="1080" height="1440" fill="#444"/></svg>',
);

const ITEM = {
  platform: 'douyin',
  awemeId: '7000000000000000009',
  type: 'images',
  desc: '测试图集',
  author: { nickname: '测试', uid: '', avatar: '' },
  cover: '',
  durationSec: 0,
  width: 1080,
  height: 1440,
  stats: { digg: 1, comment: 0, share: 0, collect: 0 },
  video: { uri: '', cleanUrl: '', watermarkUrl: '', fallbackUrl: '', ratios: [] },
  images: [
    { url: 'http://127.0.0.1:PORT/img/a.svg' },
    { url: 'http://127.0.0.1:PORT/img/b.svg' },
  ],
  music: { url: '', title: '' },
};

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname.startsWith('/' + TOKEN + '/')) {
    const name = u.pathname.slice(TOKEN.length + 2) || 'index.html';
    if (name === 'api/parse') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const json = Buffer.from(JSON.stringify({ ok: true, item: { ...ITEM, images: ITEM.images.map((x) => ({ url: x.url })) } }));
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': json.length });
        res.end(json);
      });
      return;
    }
    if (name.startsWith('img/')) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Content-Length': svg.length });
      return res.end(svg);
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
  if (u.pathname === '/api/parse') {
    const json = Buffer.from(JSON.stringify({ ok: true, item: ITEM }));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': json.length });
    return res.end(json);
  }
  res.writeHead(404).end('');
});

const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
ITEM.images = ITEM.images.map((x) => ({
  url: x.url.replace('PORT', String(port)).replace('/img/', '/' + TOKEN + '/img/'),
}));

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-mv',
  args: ['--no-sandbox', '--hide-scrollbars'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await page.goto(`http://127.0.0.1:${port}/${TOKEN}/index.html`, { waitUntil: 'networkidle2' });
await sleep(300);
await page.evaluate(() => {
  document.documentElement.style.setProperty('--safe-top', '30px');
  document.documentElement.style.setProperty('--safe-bottom', '20px');
  document.querySelector('#linkInput').value = 'https://www.douyin.com/note/7000000000000000009';
  document.querySelector('#parseBtn').click();
});
await page.waitForFunction(() => document.querySelectorAll('.tile').length > 0, { timeout: 8000 });
await sleep(300);
await page.evaluate(() => document.querySelectorAll('.tile')[0].click());
await sleep(700);

const m = await page.evaluate(() => {
  const v = document.getElementById('viewer');
  const bar = v.querySelector('.viewer-bar');
  const stage = v.querySelector('.viewer-stage');
  const act = v.querySelector('.viewer-actions');
  const save = v.querySelector('.viewer-save');
  const r = (el) => {
    const b = el.getBoundingClientRect();
    return { top: Math.round(b.top), bottom: Math.round(b.bottom), height: Math.round(b.height) };
  };
  return {
    vh: innerHeight,
    viewer: r(v),
    bar: r(bar),
    stage: r(stage),
    actions: r(act),
    save: r(save),
    saveText: save.textContent,
    classList: v.className,
    imgLoaded: (() => {
      const i = v.querySelector('.viewer-img');
      return i ? { nw: i.naturalWidth, nh: i.naturalHeight, cls: i.className } : null;
    })(),
  };
});
console.log(JSON.stringify(m, null, 2));
await page.screenshot({ path: 'E:/deepseek/cleanframe/tmp/viewer-measure.png' });

await browser.close();
server.close();
