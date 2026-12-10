/** 量设置页的盒子，找出溢出源头 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const APK = 'E:/deepseek/cleanframe/apk/净帧-1.0.0.apk';
const { readEntries, readEntryData } = await import('../../scripts/zipkit.mjs');
const buf = fs.readFileSync(APK);
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};

const http = await import('node:http');
const server = http.createServer((req, res) => {
  const name = new URL(req.url, 'http://x').pathname.replace(/^\/t\//, '') || 'index.html';
  const data = asset(name);
  if (!data) return res.writeHead(404).end('nf');
  const type = name.endsWith('.js') ? 'application/javascript' : name.endsWith('.css') ? 'text/css' : name.endsWith('.html') ? 'text/html' : 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length });
  res.end(data);
});
const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-measure',
  args: ['--no-sandbox'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${port}/t/index.html`, { waitUntil: 'networkidle2' });
await page.evaluate(() => {
  localStorage.clear();
  document.documentElement.setAttribute('data-theme', 'dark');
  document.getElementById('settingsPage').hidden = false;
});
await new Promise((r) => setTimeout(r, 400));

const out = await page.evaluate(() => {
  const pick = (sel) => {
    const n = document.querySelector(sel);
    if (!n) return null;
    const r = n.getBoundingClientRect();
    const cs = getComputedStyle(n);
    return {
      sel,
      left: Math.round(r.left),
      right: Math.round(r.right),
      w: Math.round(r.width),
      padL: cs.paddingLeft,
      padR: cs.paddingRight,
      maxW: cs.maxWidth,
      width: cs.width,
      box: cs.boxSizing,
      margin: cs.margin,
    };
  };
  return {
    viewport: window.innerWidth,
    docScrollW: document.documentElement.scrollWidth,
    bodyScrollW: document.body.scrollWidth,
    items: [
      pick('.page'),
      pick('.page-body'),
      pick('.group'),
      pick('.choice'),
      pick('.facts'),
      pick('.facts > div'),
      pick('.group-note'),
    ],
    widest: [...document.querySelectorAll('.page *')]
      .map((n) => ({ cls: n.className || n.tagName, right: Math.round(n.getBoundingClientRect().right) }))
      .sort((a, b) => b.right - a.right)
      .slice(0, 6),
  };
});
console.log(JSON.stringify(out, null, 2));
await browser.close();
server.close();
