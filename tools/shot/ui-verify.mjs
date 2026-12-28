/**
 * ui-verify.mjs — 逐项截图核对：开关配色、帮助面板层级、解析进度
 *
 * 这个脚本专门用来"看到"而不是"推断"：
 * 每个断言都顺便存一张图，颜色值直接从计算样式里读。
 */
import puppeteer from 'puppeteer-core';
import { latestApk } from './latest-apk.mjs';

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { readEntries, readEntryData } from '../../scripts/zipkit.mjs';

const OUT = 'E:/deepseek/cleanframe/tmp/verify';
fs.mkdirSync(OUT, { recursive: true });

const buf = fs.readFileSync(latestApk());
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'verifyui';
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};

/* 一个永远不返回的解析，用来观察"转圈时"的界面 */
const OK_ITEM = {
  platform: 'douyin',
  awemeId: '7000000000000000002',
  type: 'video',
  desc: '测试',
  author: { nickname: 'a', uid: '', avatar: '' },
  cover: '',
  durationSec: 10,
  width: 1080,
  height: 1920,
  stats: { digg: 1, comment: 0, share: 0, collect: 0 },
  video: { uri: '', cleanUrl: 'https://example.invalid/a.mp4', watermarkUrl: '', fallbackUrl: '', ratios: [] },
  images: [],
  music: { url: '', title: '' },
};

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (!u.pathname.startsWith('/' + TOKEN + '/')) return res.writeHead(403).end('{}');
  const rest = u.pathname.slice(TOKEN.length + 2);
  if (rest === 'api/parse') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const slow = body.includes('slow');
      const payload = slow ? { ok: false, error: '模拟超时' } : { ok: true, item: OK_ITEM };
      const json = Buffer.from(JSON.stringify(payload));
      // 慢的这条故意拖 6 秒，好看清进度提示
      const delay = slow ? 6000 : 0;
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': json.length });
        res.end(json);
      }, delay);
    });
    return;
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
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-verify',
  args: ['--no-sandbox', '--hide-scrollbars'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
page.on('console', (m) => {
  if (m.type() === 'error' && !/example\.invalid|ERR_NAME_NOT_RESOLVED/.test(m.text())) {
    problems.push('console: ' + m.text().slice(0, 120));
  }
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const check = (n, ok, d) => {
  if (!ok) fail++;
  console.log(`  ${ok ? '✔' : '✘'} ${n}${d ? '  (' + d + ')' : ''}`);
};

const load = async (theme) => {
  await page.goto(`http://127.0.0.1:${port}/${TOKEN}/index.html`, { waitUntil: 'networkidle2' });
  await page.evaluate((t) => {
    localStorage.clear();
    localStorage.setItem('cf.theme', t);
    document.documentElement.setAttribute('data-theme', t);
  }, theme);
  await sleep(250);
};

/* ---------- 开关配色 ---------- */
for (const theme of ['dark', 'black', 'light']) {
  await load(theme);
  await page.click('#settingsBtn');
  await sleep(420);

  // 开启态：两个开关默认都是开的
  const onBg = await page.evaluate(() => {
    const s = document.querySelector('#autoPasteBtn .switch');
    return getComputedStyle(s).backgroundColor;
  });

  // 关闭态：真的点一下把第二个关掉，等过渡结束再读
  await page.click('#confirmDelBtn');
  await sleep(420);
  const offState = await page.evaluate(() => {
    const b = document.getElementById('confirmDelBtn');
    const s = b.querySelector('.switch');
    return {
      checked: b.getAttribute('aria-checked'),
      bg: getComputedStyle(s).backgroundColor,
      knob: getComputedStyle(s, '::after').backgroundColor,
      stored: JSON.parse(localStorage.getItem('cf.prefs.v1') || '{}').confirmDel,
    };
  });

  const rgb = (s) => (s.match(/\d+/g) || []).map(Number);
  const [r, g, b] = rgb(onBg);
  const isGreen = g > r + 35 && g > b + 35;
  check(`${theme} 开关开启是绿色`, isGreen, onBg);
  check(`${theme} 关掉后变回灰色`, offState.checked === 'false' && offState.stored === false, `checked=${offState.checked} stored=${offState.stored}`);
  const [r2, g2, b2] = rgb(offState.bg);
  // 灰色：三通道接近（允许 alpha 叠加造成的整体偏暗）
  check(`${theme} 关闭态不是绿色`, !(g2 > r2 + 35 && g2 > b2 + 35), offState.bg);
  check(`${theme} 滑块是白色`, rgb(offState.knob)[0] > 240, offState.knob);

  await page.screenshot({ path: path.join(OUT, `switch-${theme}.png`) });
  // 复位，避免影响后续主题
  await page.click('#confirmDelBtn');
  await sleep(200);
  await page.click('#settingsBack');
  await sleep(300);
}

/* ---------- 设置页里的"使用说明"必须能打开 ---------- */
await load('dark');
await page.click('#settingsBtn');
await sleep(400);
await page.click('#openHelpBtn');
await sleep(400);

const sheet = await page.evaluate(() => {
  const s = document.getElementById('helpSheet');
  const panel = s.querySelector('.sheet-panel');
  if (!s || s.hidden) return { open: false };
  // 关键：面板必须真的在最上层，而不是被设置页盖住
  const r = panel.getBoundingClientRect();
  const cx = Math.round(r.left + r.width / 2);
  const cy = Math.round(r.top + 20);
  const top = document.elementFromPoint(cx, cy);
  return {
    open: true,
    visible: r.width > 0 && r.height > 0,
    onTop: !!top && (panel.contains(top) || top === panel),
    topClass: top ? top.className || top.tagName : 'null',
    z: getComputedStyle(s).zIndex,
    pageZ: getComputedStyle(document.getElementById('settingsPage')).zIndex,
  };
});
check('设置页里点使用说明能打开', sheet.open && sheet.visible);
check('说明面板盖在设置页之上', sheet.onTop, `sheet z=${sheet.z} page z=${sheet.pageZ} top=${sheet.topClass}`);
await page.screenshot({ path: path.join(OUT, 'help-from-settings.png') });

// 关掉说明，设置页还在
await page.click('#closeHelp');
await sleep(300);
const back = await page.evaluate(() => ({
  help: document.getElementById('helpSheet').hidden,
  settings: !document.getElementById('settingsPage').hidden,
}));
check('关掉说明后设置页还在', back.help && back.settings);
await page.click('#settingsBack');
await sleep(350);

/* ---------- 首页的帮助按钮 ---------- */
await page.click('#helpBtn');
await sleep(350);
const home = await page.evaluate(() => {
  const s = document.getElementById('helpSheet');
  return { open: !s.hidden, items: s.querySelectorAll('.help li').length };
});
check('首页帮助按钮可用', home.open && home.items >= 4, `li=${home.items}`);
await page.screenshot({ path: path.join(OUT, 'help-from-home.png') });
await page.click('#closeHelp');
await sleep(250);

/* ---------- 解析中的进度提示 ---------- */
await page.evaluate(() => {
  document.querySelector('#linkInput').value = 'https://www.douyin.com/video/slow';
  document.querySelector('#parseBtn').click();
});
await sleep(600);
const p1 = await page.evaluate(() => ({
  hint: document.getElementById('elapsed').textContent,
  label: document.querySelector('#parseBtn .btn-label').textContent,
  busy: document.body.classList.contains('is-loading'),
}));
check('解析中显示进度提示', p1.hint.length > 0, p1.hint);
check('解析中按钮变提取中', p1.label === '提取中', p1.label);
await page.screenshot({ path: path.join(OUT, 'parsing.png') });

// 进度文案应当推进
await sleep(2600);
const p2 = await page.evaluate(() => document.getElementById('elapsed').textContent);
check('进度提示会推进', p2 !== p1.hint, `${p1.hint} → ${p2}`);
await page.screenshot({ path: path.join(OUT, 'parsing-2.png') });

await browser.close();
server.close();
console.log('\n  控制台问题:', problems.length ? problems : '无');
console.log(fail === 0 && problems.length === 0 ? '\n  全部通过\n' : `\n  失败 ${fail} 项\n`);
process.exit(fail === 0 && problems.length === 0 ? 0 : 1);
