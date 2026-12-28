/**
 * ui-topgap.mjs — 模拟真机注入 safe-area，量顶部间距是否合理
 *
 * 之前原生把物理像素当 CSS px 注入，1080p 机型上顶部多出一大块空白。
 * 这里按 densities 逐个模拟，确认顶部间距落在合理区间（状态栏高度附近）。
 */
import puppeteer from 'puppeteer-core';
import { latestApk } from './latest-apk.mjs';

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { readEntries, readEntryData } from '../../scripts/zipkit.mjs';

const OUT = 'E:/deepseek/cleanframe/tmp/topgap';
fs.mkdirSync(OUT, { recursive: true });

const buf = fs.readFileSync(latestApk());
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'topgap';
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};

const server = http.createServer((req, res) => {
  const name = new URL(req.url, 'http://x').pathname.replace(/^\/topgap\//, '') || 'index.html';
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
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-topgap',
  args: ['--no-sandbox', '--hide-scrollbars'],
  defaultViewport: { width: 393, height: 851, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
let fail = 0;
const check = (n, ok, d) => {
  if (!ok) fail++;
  console.log(`  ${ok ? '✔' : '✘'} ${n}${d ? '  (' + d + ')' : ''}`);
};

/* 常见机型：状态栏物理像素 / 密度 => 正确的 CSS px */
const DEVICES = [
  { name: '1080p 3x（你的截图机型）', statusPx: 66, density: 3.0 },
  { name: '1440p 3.5x', statusPx: 77, density: 3.5 },
  { name: '1080p 2.75x', statusPx: 66, density: 2.75 },
  { name: '720p 2x', statusPx: 48, density: 2.0 },
];

console.log('\n=== 顶部间距（设置页）===');
for (const d of DEVICES) {
  await page.goto(`http://127.0.0.1:${port}/${TOKEN}/index.html`, { waitUntil: 'networkidle2' });
  // 模拟原生注入：正确做法是物理像素 / 密度
  const cssTop = Math.round(d.statusPx / d.density);
  await page.evaluate(
    ({ top }) => {
      localStorage.clear();
      document.documentElement.setAttribute('data-theme', 'dark');
      document.documentElement.style.setProperty('--safe-top', top + 'px');
      document.documentElement.style.setProperty('--safe-bottom', '24px');
      document.documentElement.setAttribute('data-native', '1');
      document.getElementById('settingsPage').hidden = false;
    },
    { top: cssTop },
  );
  await new Promise((r) => setTimeout(r, 320));

  const m = await page.evaluate(() => {
    const head = document.querySelector('.page-head');
    const title = document.querySelector('.page-title');
    const firstGroup = document.querySelector('.page-body .group');
    const hr = head.getBoundingClientRect();
    const tr = title.getBoundingClientRect();
    const gr = firstGroup.getBoundingClientRect();
    return {
      headTop: Math.round(hr.top),
      titleTop: Math.round(tr.top),
      firstGroupTop: Math.round(gr.top),
      rowH: Math.round(document.querySelector('.choice').getBoundingClientRect().height),
    };
  });

  // 期望：标题紧跟在状态栏下面，第一组不要离得太远
  const okTitle = m.titleTop <= d.statusPx / d.density + 40;
  const okGroup = m.firstGroupTop - m.titleTop < 130;
  check(
    `${d.name}`,
    okTitle && okGroup,
    `safe-top=${cssTop}px 标题@${m.titleTop} 首组@${m.firstGroupTop} 行高=${m.rowH}`,
  );

  await page.screenshot({ path: path.join(OUT, `settings-${Math.round(d.density * 100)}.png`) });
}

/* 首页也顺手看一眼 */
await page.goto(`http://127.0.0.1:${port}/${TOKEN}/index.html`, { waitUntil: 'networkidle2' });
await page.evaluate(() => {
  document.documentElement.style.setProperty('--safe-top', '22px');
  document.getElementById('settingsPage').hidden = true;
});
await new Promise((r) => setTimeout(r, 250));
const home = await page.evaluate(() => {
  const ident = document.querySelector('.ident');
  return { top: Math.round(ident.getBoundingClientRect().top) };
});
check('首页标题不被状态栏压住', home.top >= 20 && home.top < 70, `ident@${home.top}px`);
await page.screenshot({ path: path.join(OUT, 'home.png') });

await browser.close();
server.close();
console.log(fail === 0 ? '\n  全部通过\n' : `\n  失败 ${fail} 项\n`);
process.exit(fail === 0 ? 0 : 1);
