/**
 * 调试开关配色：打印真实 DOM 与命中规则
 */
import puppeteer from 'puppeteer-core';
import { latestApk } from './latest-apk.mjs';

import fs from 'node:fs';
import http from 'node:http';
import { readEntries, readEntryData } from '../../scripts/zipkit.mjs';

const buf = fs.readFileSync(latestApk());
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'dbgsw';
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};

const server = http.createServer((req, res) => {
  const name = new URL(req.url, 'http://x').pathname.replace(/^\/dbgsw\//, '') || 'index.html';
  const data = asset(name);
  if (!data) return res.writeHead(404).end('nf');
  const type = name.endsWith('.js')
    ? 'application/javascript'
    : name.endsWith('.css')
      ? 'text/css'
      : name.endsWith('.html')
        ? 'text/html'
        : 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length });
  res.end(data);
});
const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-dbgsw',
  args: ['--no-sandbox'],
  defaultViewport: { width: 390, height: 844, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${port}/${TOKEN}/index.html`, { waitUntil: 'networkidle2' });
await page.evaluate(() => {
  localStorage.clear();
  document.documentElement.setAttribute('data-theme', 'dark');
  document.getElementById('settingsPage').hidden = false;
});
await new Promise((r) => setTimeout(r, 350));

const out = await page.evaluate(() => {
  const dump = (id) => {
    const btn = document.getElementById(id);
    if (!btn) return { id, missing: true };
    const sw = btn.querySelector('.switch');
    return {
      id,
      cls: btn.className,
      checked: btn.getAttribute('aria-checked'),
      hasSwitch: !!sw,
      switchCls: sw ? sw.className : null,
      bg: sw ? getComputedStyle(sw).backgroundColor : null,
      knob: sw ? getComputedStyle(sw, '::after').backgroundColor : null,
    };
  };
  const before = [dump('autoPasteBtn'), dump('confirmDelBtn')];

  // 真的点一下第二个开关，看它是否变灰
  document.getElementById('confirmDelBtn').click();

  const afterClick = [dump('autoPasteBtn'), dump('confirmDelBtn')];
  return { before, afterClick, buttons: [...document.querySelectorAll('[role=switch]')].map((b) => b.id) };
});
console.log(JSON.stringify(out, null, 2));
await browser.close();
server.close();
