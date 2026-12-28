/**
 * shot-home.mjs — 主页与结果页截图，用于人工核对视觉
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
const OUT = 'E:/deepseek/cleanframe/tmp/shots';
fs.mkdirSync(OUT, { recursive: true });

const buf = fs.readFileSync(latestApk());
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'shothome';
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};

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
    res.writeHead(403).end('skip');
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

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-shot',
  args: ['--no-sandbox', '--hide-scrollbars'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const theme of ['light', 'dark']) {
  await page.goto(`http://127.0.0.1:${port}/${TOKEN}/index.html`, { waitUntil: 'networkidle2' });
  await page.evaluate((t) => {
    localStorage.clear();
    localStorage.setItem('cf.theme', t);
    document.documentElement.setAttribute('data-theme', t);
  }, theme);
  await page.reload({ waitUntil: 'networkidle2' });
  await sleep(500);
  await page.screenshot({ path: path.join(OUT, `home-${theme}.png`) });
  console.log('主页', theme, 'ok');
}

// 视频结果页
await page.evaluate(() => {
  document.querySelector('#linkInput').value = 'https://www.douyin.com/video/7665930064613199114';
});
await page.click('#parseBtn');
await page.waitForFunction(() => document.querySelectorAll('.result').length > 0, { timeout: 60000 });
await sleep(2500);
await page.screenshot({ path: path.join(OUT, 'result-video.png') });
const btns = await page.evaluate(() => [...document.querySelectorAll('.actions .btn')].map((b) => b.textContent.trim()));
const quality = await page.evaluate(() => [...document.querySelectorAll('.seg button')].map((b) => `${b.textContent}:${b.getAttribute('aria-pressed')}`));
console.log('按钮:', btns.join(' / '));
console.log('清晰度:', quality.join(' , '));

await browser.close();
server.close();
