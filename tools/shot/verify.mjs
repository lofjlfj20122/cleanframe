/**
 * verify.mjs — 用 puppeteer-core 打开真实页面，走完「粘贴 → 提取 → 结果 → 深浅色」全流程并截图。
 * 用法：node tools/shot/verify.mjs [baseUrl]
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const base = process.argv[2] || 'http://127.0.0.1:8787';
const outDir = path.resolve('E:/deepseek/cleanframe/tmp/shots');
fs.mkdirSync(outDir, { recursive: true });

const BROWSER = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => fs.existsSync(p));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: BROWSER,
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-profile',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--force-color-profile=srgb'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});

const page = await browser.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push('console: ' + m.text());
});
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('requestfailed', (r) => {
  const u = r.url();
  const err = (r.failure() && r.failure().errorText) || '';
  // 抖音图床偶尔 403，切清晰度会主动中断上一个请求，都不算致命
  if (/douyinpic|byteimg/.test(u)) return;
  if (err.includes('ERR_ABORTED')) return;
  errors.push('reqfail: ' + u.slice(0, 160) + ' ' + err);
});

async function shot(name, fullPage = false) {
  const file = path.join(outDir, name);
  await page.screenshot({ path: file, fullPage });
  console.log('  shot ->', name);
}

console.log('打开', base);
await page.goto(base, { waitUntil: 'networkidle2', timeout: 30000 });
await page.evaluate(() => {
  localStorage.clear();
  document.querySelector('#linkInput').value = '';
  document.querySelector('#alerts').replaceChildren();
});
await sleep(700);
await shot('v1-empty-light.png');

// 深色
await page.evaluate(() => {
  document.documentElement.setAttribute('data-theme', 'dark');
  localStorage.setItem('cf.theme', 'dark');
});
await sleep(300);
await shot('v2-empty-dark.png');
await page.evaluate(() => {
  document.documentElement.setAttribute('data-theme', 'light');
  localStorage.setItem('cf.theme', 'light');
});
await sleep(200);

// 输入并解析
console.log('填入分享文案并解析…');
await page.evaluate(() => {
  document.querySelector('#linkInput').value = '';
});
await page.click('#linkInput');
await page.type('#linkInput', '3.11 复制打开抖音，看看【鱼亦乐的作品】 https://v.douyin.com/aAQgycBvBp0/ LwS:/ 01/22', {
  delay: 2,
});
const t0 = Date.now();
await page.click('#parseBtn');

await page.waitForFunction(() => !!document.querySelector('.card .title'), { timeout: 40000 });
console.log('  解析完成，用时', Date.now() - t0, 'ms');
await sleep(1200);
await shot('v3-result-light.png');
await shot('v3-result-light-full.png', true);

// 切 720P
const segs = await page.$$('.seg button');
if (segs[1]) {
  await segs[1].click();
  await sleep(600);
  await shot('v4-quality-720.png');
}

// 深色结果
await page.evaluate(() => {
  document.documentElement.setAttribute('data-theme', 'dark');
});
await sleep(500);
await shot('v5-result-dark.png');

// 回到浅色 + 打开说明面板
await page.evaluate(() => {
  document.documentElement.setAttribute('data-theme', 'light');
});
await page.click('#helpBtn');
await sleep(400);
await shot('v6-help.png');

// 收集结果信息
const info = await page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  return {
    title: q('.card .title') && q('.card .title').textContent.slice(0, 40),
    author: q('.card .author') && q('.card .author').textContent,
    stats: q('.card .stats') && q('.card .stats').textContent,
    videoSrc: q('video.preview') && q('video.preview').src,
    buttons: [...document.querySelectorAll('.dl-row .btn')].map((b) => b.textContent.trim()),
    theme: document.documentElement.getAttribute('data-theme'),
    historyCount: document.querySelectorAll('#historyList li').length,
  };
});
console.log('\n页面状态:', JSON.stringify(info, null, 2));
console.log('\n运行时错误:', errors.length ? errors : '无');

await browser.close();
if (errors.length) process.exitCode = 1;
