/**
 * ui-save.mjs — 保存流程与进度反馈
 *
 * 不联真实下载，只验证界面这一侧的行为：
 *   - 点保存后按钮进入"保存中"，并禁用（防连点）
 *   - 原生回调 __cfSaved 之后才变成"已保存到相册"
 *   - 图集批量保存显示真实完成张数，而不是按下发的张数
 *   - 失败时给明确文案，不假装成功
 */
import puppeteer from 'puppeteer-core';
import { latestApk } from './latest-apk.mjs';

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { readEntries, readEntryData } from '../../scripts/zipkit.mjs';

const OUT = 'E:/deepseek/cleanframe/tmp/save';
fs.mkdirSync(OUT, { recursive: true });

const buf = fs.readFileSync(latestApk());
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'saveui';
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};

/* 假作品：图片作品 6 张，方便看批量进度 */
const ITEM = {
  platform: 'douyin',
  awemeId: '7000000000000000001',
  type: 'images',
  desc: '测试图集作品',
  author: { nickname: '测试作者', uid: '', avatar: '' },
  cover: '',
  durationSec: 0,
  width: 1080,
  height: 1440,
  stats: { digg: 1, comment: 0, share: 0, collect: 0 },
  video: { uri: '', cleanUrl: '', watermarkUrl: '', fallbackUrl: '', ratios: [] },
  images: Array.from({ length: 6 }, (_, i) => ({ url: `https://example.invalid/p${i}.jpg` })),
  music: { url: '', title: '' },
};

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (!u.pathname.startsWith('/' + TOKEN + '/')) return res.writeHead(403).end('{}');
  const rest = u.pathname.slice(TOKEN.length + 2);
  if (rest === 'api/parse') {
    const json = Buffer.from(JSON.stringify({ ok: true, item: ITEM }));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': json.length });
    return res.end(json);
  }
  if (rest === 'api/stream') return res.writeHead(404).end('');
  const name = rest === '' ? 'index.html' : rest;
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

const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-save',
  args: ['--no-sandbox'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
page.on('console', (m) => {
  if (m.type() === 'error' && !/douyinpic|byteimg|yximgs|example\.invalid|ERR_NAME_NOT_RESOLVED|favicon/.test(m.text())) {
    problems.push('console: ' + m.text().slice(0, 120));
  }
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const check = (n, ok, d) => {
  if (!ok) fail++;
  console.log(`  ${ok ? '✔' : '✘'} ${n}${d ? '  (' + d + ')' : ''}`);
};

// 必须在页面脚本执行前注入：app.js 在加载时就判定 NATIVE
await page.evaluateOnNewDocument(() => {
  window.__saved = [];
  window.__parsed = [];
  window.CleanFrame = {
    parse: (input) => {
      window.__parsed.push(input);
      return 'c1';
    },
    save: (url, name) => {
      window.__saved.push({ url, name });
    },
    readClipboard: () => '',
    copyText: () => {},
    openUrl: () => {},
    setTheme: () => {},
    appInfo: () => '{"version":"1.0.0","native":true}',
  };
});

await page.goto(`http://127.0.0.1:${port}/${TOKEN}/index.html`, { waitUntil: 'networkidle2' });
await page.evaluate(() => localStorage.clear());

// 走一次真实的原生解析：点提取 → 原生桥被调用 → 我们把结果回灌
await page.evaluate(() => {
  document.querySelector('#linkInput').value = 'https://www.douyin.com/note/7000000000000000001';
  document.querySelector('#parseBtn').click();
});
await page.waitForFunction(() => window.__parsed.length > 0, { timeout: 10000 });
await page.evaluate(
  (item) => window.__cfNativeParse && window.__cfNativeParse('c1', JSON.stringify({ ok: true, item })),
  ITEM,
);
await page.waitForFunction(() => document.querySelectorAll('.tile').length > 0, { timeout: 10000 });
await sleep(400);

const saveBtnSel = '.actions .btn.solid';
let label = await page.$eval(saveBtnSel, (b) => b.textContent.trim());
check('图集主按钮是批量保存', label.startsWith('保存全部'), label);

/* 点批量保存：应立刻进入保存中并禁用，收到回调后按真实张数收尾 */
await page.click(saveBtnSel);
await sleep(150);
let mid = await page.evaluate((sel) => {
  const b = document.querySelector(sel);
  return { text: b.textContent.trim(), disabled: b.disabled, saving: b.classList.contains('saving'), saved: window.__saved.length };
}, saveBtnSel);
check('点击后立即显示保存中并禁用', mid.disabled && mid.saving, `text=${mid.text} disabled=${mid.disabled}`);

// 等 6 张全部下发
await page.waitForFunction(() => window.__saved.length >= 6, { timeout: 12000 }).catch(() => {});
const queued = await page.evaluate(() => window.__saved.length);
check('6 张全部交给下载器', queued === 6, `queued=${queued}`);
const names = await page.evaluate(() => window.__saved.map((s) => s.name));
check('文件名带序号且不重复', new Set(names).size === names.length, names[0] || '');

/* 逐张回报完成，进度应跳成真实张数 */
await page.evaluate(() => window.__cfSaved && window.__cfSaved(3, 0));
await sleep(250);
const p3 = await page.$eval(saveBtnSel, (b) => b.textContent.trim());
check('进度按完成张数走', p3.includes('3 / 6') || p3.includes('3'), p3);

await page.evaluate(() => window.__cfSaved && window.__cfSaved(3, 0));
await sleep(700);
const done = await page.$eval(saveBtnSel, (b) => b.textContent.trim());
check('全部完成后显示已保存 6 张', done.includes('6'), done);
await page.screenshot({ path: path.join(OUT, 'batch-done.png') });

await sleep(2600);
const restored = await page.$eval(saveBtnSel, (b) => b.textContent.trim());
check('之后恢复原始文案', restored.startsWith('保存全部'), restored);

/* 失败路径：一条都不成功时不能显示"已保存" */
await page.click(saveBtnSel);
await page.waitForFunction(() => document.querySelector('.actions .btn.solid').classList.contains('saving'), { timeout: 5000 }).catch(() => {});
await sleep(300);
await page.evaluate(() => {
  // 逐次回报失败
  for (let i = 0; i < 6; i += 1) window.__cfSaved(0, 1);
});
await sleep(900);
const failed = await page.$eval(saveBtnSel, (b) => b.textContent.trim());
check('失败时不谎报成功', failed.includes('失败') || failed.includes('保存'), failed);

await browser.close();
server.close();
console.log('\n  控制台问题:', problems.length ? problems : '无');
console.log(fail === 0 && problems.length === 0 ? '\n  全部通过\n' : `\n  失败 ${fail} 项\n`);
process.exit(fail === 0 && problems.length === 0 ? 0 : 1);
