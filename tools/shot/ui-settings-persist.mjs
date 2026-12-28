/**
 * ui-settings-persist.mjs — 设置不能丢
 *
 * 回归两件事：
 *   1. 本地服务端口固定（PREFERRED_PORT），origin 不变 → localStorage 自然保留
 *   2. 端口万一被迫回退（被占用），原生 SharedPreferences 里还有一份兜底
 *
 * 用两个不同端口的 server 模拟 origin 变化。
 * 原生存储用 Node 侧的一个对象模拟：每次导航前注入快照，操作后读回来。
 */
import puppeteer from 'puppeteer-core';
import { latestApk } from './latest-apk.mjs';

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { readEntries, readEntryData } from '../../scripts/zipkit.mjs';

const OUT = 'E:/deepseek/cleanframe/tmp/persist';
fs.mkdirSync(OUT, { recursive: true });

const buf = fs.readFileSync(latestApk());
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'persist1';
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};

function makeServer() {
  return http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (!u.pathname.startsWith('/' + TOKEN + '/')) return res.writeHead(403).end('{}');
    const name = u.pathname.slice(TOKEN.length + 2) || 'index.html';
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
}

const s1 = makeServer();
const s2 = makeServer();
const port1 = await new Promise((r) => s1.listen(0, '127.0.0.1', () => r(s1.address().port)));
const port2 = await new Promise((r) => s2.listen(0, '127.0.0.1', () => r(s2.address().port)));

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-persist',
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

/* 模拟原生 SharedPreferences（跨导航持久） */
let nativeStore = {};

async function goto(url) {
  await page.evaluateOnNewDocument((snap) => {
    window.__nativeStore = JSON.parse(snap);
    window.CleanFrame = {
      parse: () => 'c1',
      save: () => {},
      readClipboard: () => '',
      copyText: () => {},
      openUrl: () => {},
      setTheme: (t) => {
        window.__nativeStore.theme = t;
      },
      getTheme: () => window.__nativeStore.theme || '',
      getPrefs: () => window.__nativeStore.prefs || '{}',
      setPrefs: (j) => {
        window.__nativeStore.prefs = j;
      },
      kvGet: (k) => window.__nativeStore['kv_' + k] || '',
      kvSet: (k, v) => {
        window.__nativeStore['kv_' + k] = v;
      },
      appInfo: () => '{"name":"净帧","version":"1.0.3","native":true}',
    };
  }, JSON.stringify(nativeStore));
  await page.goto(url, { waitUntil: 'networkidle2' });
  await sleep(300);
}

async function saveNative() {
  nativeStore = await page.evaluate(() => window.__nativeStore || {});
}

const url1 = `http://127.0.0.1:${port1}/${TOKEN}/index.html`;
const url2 = `http://127.0.0.1:${port2}/${TOKEN}/index.html`;

/* 在 origin1 上改设置 */
await goto(url1);
await page.evaluate(() => localStorage.clear());
await page.click('#settingsBtn');
await sleep(400);
await page.click('#confirmDelBtn'); // 关掉「清空前先确认」
await sleep(300);
await saveNative();

const after1 = await page.evaluate(() => ({
  local: JSON.parse(localStorage.getItem('cf.prefs.v1') || '{}'),
}));
check('设置写入 localStorage', after1.local.confirmDel === false, JSON.stringify(after1.local));
check('设置也写入原生兜底', !!nativeStore.prefs && JSON.parse(nativeStore.prefs).confirmDel === false, String(nativeStore.prefs));
await page.screenshot({ path: path.join(OUT, 'origin1.png') });

/* 模拟端口回退：换到另一个 origin（相当于 localStorage 是空的） */
await page.evaluate(() => localStorage.clear());
await goto(url2);
await page.click('#settingsBtn');
await sleep(400);
const after2 = await page.evaluate(() => ({
  local: localStorage.getItem('cf.prefs.v1'),
  checked: document.getElementById('confirmDelBtn').getAttribute('aria-checked'),
}));
check('换 origin 后从原生读回设置', after2.local && JSON.parse(after2.local).confirmDel === false, String(after2.local));
check('界面显示的是读回的状态', after2.checked === 'false', after2.checked);
await page.screenshot({ path: path.join(OUT, 'origin2-restored.png') });

/* 主题同理 */
nativeStore.theme = 'dark';
await goto(url1);
const theme = await page.evaluate(() => ({
  attr: document.documentElement.getAttribute('data-theme'),
  saved: localStorage.getItem('cf.theme'),
}));
check('换 origin 后主题也读回来', theme.attr === 'dark', `${theme.attr} / saved=${theme.saved}`);

await browser.close();
s1.close();
s2.close();
console.log('\n  页面错误:', problems.length ? problems : '无');
console.log(fail === 0 && problems.length === 0 ? '\n  全部通过\n' : `\n  失败 ${fail} 项\n`);
process.exit(fail === 0 && problems.length === 0 ? 0 : 1);
