/**
 * ui-update.mjs — 「关于」分组与检查更新
 *
 * 覆盖三种结果：有新版本 / 已是最新 / 网络失败。
 * 用拦截 fetch 的方式模拟，不真连 GitHub。
 */
import puppeteer from 'puppeteer-core';
import { latestApk } from './latest-apk.mjs';

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { readEntries, readEntryData } from '../../scripts/zipkit.mjs';

const OUT = 'E:/deepseek/cleanframe/tmp/update';
fs.mkdirSync(OUT, { recursive: true });

const buf = fs.readFileSync(latestApk());
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'upd';
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};

const server = http.createServer((req, res) => {
  const name = new URL(req.url, 'http://x').pathname.replace(/^\/upd\//, '') || 'index.html';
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
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-update',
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

// 桥：记录 openUrl 被打开成什么
await page.evaluateOnNewDocument(() => {
  window.__opened = [];
  window.CleanFrame = {
    parse: () => 'c1',
    save: () => {},
    readClipboard: () => '',
    copyText: () => {},
    openUrl: (u) => window.__opened.push(u),
    setTheme: () => {},
    appInfo: () => '{"name":"净帧","version":"1.0.0","native":true}',
  };
});

await page.goto(`http://127.0.0.1:${port}/upd/index.html`, { waitUntil: 'networkidle2' });
await page.evaluate(() => {
  localStorage.clear();
  document.documentElement.setAttribute('data-theme', 'dark');
});
await sleep(300);

await page.click('#settingsBtn');
await sleep(420);

/* 关于分组的三行都在 */
const rows = await page.evaluate(() => ({
  repo: !!document.getElementById('aboutRepoBtn'),
  upd: !!document.getElementById('checkUpdateBtn'),
  lic: !!document.getElementById('aboutLicenceBtn'),
  hint: document.getElementById('updateHint').textContent,
  version: document.getElementById('versionText').textContent,
}));
check('关于里有项目主页', rows.repo);
check('关于里有检查更新', rows.upd);
check('保留许可声明', rows.lic);
check('初始提示显示当前版本', rows.hint.includes('1.0.0'), rows.hint);
check('版本号来自安装包', rows.version === '1.0.0', rows.version);
await page.screenshot({ path: path.join(OUT, 'about.png') });

/* 点项目主页应当打开仓库地址 */
await page.click('#aboutRepoBtn');
await sleep(250);
const opened = await page.evaluate(() => window.__opened.slice());
check('项目主页打开的是 GitHub 仓库', opened.some((u) => u.includes('github.com/lofjlfj20122/cleanframe')), opened[0] || '');

/* --- 场景 1：已是最新 --- */
await page.evaluate(() => {
  window.fetch = async () => ({ ok: true, json: async () => ({ tag_name: 'v1.0.0' }) });
});
await page.click('#checkUpdateBtn');
await sleep(600);
let dlg = await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  if (!d) return null;
  return { title: d.querySelector('.dialog-title')?.textContent || '', btns: [...d.querySelectorAll('.dialog-btn')].map((b) => b.textContent) };
});
check('已是最新时给出提示', !!dlg && dlg.title.includes('最新'), dlg ? dlg.title : '无对话框');
check('提示框只有一个按钮', !!dlg && dlg.btns.length === 1, dlg ? dlg.btns.join('/') : '');
await page.screenshot({ path: path.join(OUT, 'up-to-date.png') });
await page.evaluate(() => document.querySelector('.dialog-btn').click());
await sleep(300);

/* --- 场景 2：有新版本 --- */
await page.evaluate(() => {
  window.fetch = async () => ({ ok: true, json: async () => ({ tag_name: 'v1.2.0' }) });
  window.__opened.length = 0;
});
await page.click('#checkUpdateBtn');
await sleep(600);
dlg = await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  if (!d) return null;
  return { title: d.querySelector('.dialog-title')?.textContent || '', body: d.querySelector('.dialog-body')?.textContent || '', btns: [...d.querySelectorAll('.dialog-btn')].map((b) => b.textContent) };
});
check('检测到新版本', !!dlg && dlg.title.includes('1.2.0'), dlg ? dlg.title : '无对话框');
check('说明了覆盖安装会保留记录', !!dlg && /保留/.test(dlg.body), dlg ? dlg.body.slice(0, 30) : '');
await page.screenshot({ path: path.join(OUT, 'new-version.png') });
await page.evaluate(() => document.querySelector('.dialog-btn').click());
await sleep(400);
const opened2 = await page.evaluate(() => window.__opened.slice());
check('点去下载打开 releases 页', opened2.some((u) => u.includes('/releases')), opened2[0] || '');

/* --- 场景 3：网络失败 --- */
await page.evaluate(() => {
  window.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  window.__opened.length = 0;
});
await page.click('#checkUpdateBtn');
await sleep(600);
dlg = await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  if (!d) return null;
  return { title: d.querySelector('.dialog-title')?.textContent || '', btns: [...d.querySelectorAll('.dialog-btn')].map((b) => b.textContent) };
});
check('网络失败有明确提示', !!dlg && /失败/.test(dlg.title), dlg ? dlg.title : '无对话框');
check('失败时提供项目主页兜底', !!dlg && dlg.btns.some((b) => b.includes('主页')), dlg ? dlg.btns.join('/') : '');
await page.screenshot({ path: path.join(OUT, 'failed.png') });
await page.evaluate(() => document.querySelector('.dialog-btn').click());
await sleep(400);
const opened3 = await page.evaluate(() => window.__opened.slice());
check('失败兜底打开仓库', opened3.some((u) => u.includes('github.com/lofjlfj20122')), opened3[0] || '');

/* 版本尾巴提示应恢复可用 */
const hintAfter = await page.$eval('#updateHint', (e) => e.textContent);
check('失败后提示不卡在检查中', !hintAfter.includes('正在检查'), hintAfter);

await browser.close();
server.close();
console.log('\n  页面错误:', problems.length ? problems : '无');
console.log(fail === 0 && problems.length === 0 ? '\n  全部通过\n' : `\n  失败 ${fail} 项\n`);
process.exit(fail === 0 && problems.length === 0 ? 0 : 1);
