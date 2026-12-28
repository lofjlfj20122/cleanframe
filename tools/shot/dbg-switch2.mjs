import puppeteer from 'puppeteer-core';
import { latestApk } from './latest-apk.mjs';

import fs from 'node:fs';
import http from 'node:http';
import { readEntries, readEntryData } from '../../scripts/zipkit.mjs';

const buf = fs.readFileSync(latestApk());
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};

const server = http.createServer((req, res) => {
  const name = new URL(req.url, 'http://x').pathname.replace(/^\/d2\//, '') || 'index.html';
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
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-d2',
  args: ['--no-sandbox'],
  defaultViewport: { width: 390, height: 844, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${port}/d2/index.html`, { waitUntil: 'networkidle2' });
await page.evaluate(() => {
  localStorage.clear();
  document.documentElement.setAttribute('data-theme', 'dark');
  document.getElementById('settingsPage').hidden = false;
  // 直接改属性，不触发任何点击，排除 :active / :hover 干扰
  document.getElementById('confirmDelBtn').setAttribute('aria-checked', 'false');
});
await new Promise((r) => setTimeout(r, 400));

const out = await page.evaluate(() => {
  const btn = document.getElementById('confirmDelBtn');
  const sw = btn.querySelector('.switch');
  const cs = getComputedStyle(sw);
  // 找出所有匹配该元素的 CSS 规则
  const matched = [];
  for (const sheet of document.styleSheets) {
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    const walk = (list) => {
      for (const r of list) {
        if (r.cssRules) walk(r.cssRules);
        if (!r.selectorText) continue;
        let hit = false;
        try {
          hit = sw.matches(r.selectorText);
        } catch {}
        if (hit && /background/.test(r.cssText)) {
          matched.push({ sel: r.selectorText, css: r.style.background || r.style.backgroundColor });
        }
      }
    };
    walk(rules);
  }
  return {
    checked: btn.getAttribute('aria-checked'),
    cls: btn.className,
    bg: cs.backgroundColor,
    varOff: getComputedStyle(document.documentElement).getPropertyValue('--switch-off'),
    varOn: getComputedStyle(document.documentElement).getPropertyValue('--switch-on'),
    matched,
  };
});
console.log(JSON.stringify(out, null, 2));
await browser.close();
server.close();
