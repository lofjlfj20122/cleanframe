/**
 * ui-check2.mjs — 预览交互（单击收起控件 / 双击缩放 / 下滑关闭 / 设置页）
 *
 * 用 CDP 的 Input.dispatchTouchEvent 发真实触摸事件，比合成 PointerEvent 更接近手机。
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
const OUT = 'E:/deepseek/cleanframe/tmp/check2';
fs.mkdirSync(OUT, { recursive: true });

const APK = latestApk();
const buf = fs.readFileSync(APK);
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'check2abc';
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};
const ALLOWED =
  /(^|\.)(douyin\.com|iesdouyin\.com|snssdk\.com|douyinvod\.com|douyinpic\.com|byteimg\.com|kuaishou\.com|gifshow\.com|kwimgs\.com|yximgs\.com|kwaicdn\.com|chenzhongtech\.com|kuaishouzt\.com)$/i;

function proxyStream(target, req, res) {
  const follow = (url, hops = 0) => {
    const lib = url.startsWith('https') ? require('node:https') : require('node:http');
    const rq = lib.request(
      url,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
          Referer: 'https://www.douyin.com/',
          ...(req.headers.range ? { Range: req.headers.range } : {}),
        },
      },
      (up) => {
        if (up.statusCode >= 300 && up.statusCode < 400 && up.headers.location && hops < 5) {
          up.resume();
          follow(new URL(up.headers.location, url).toString(), hops + 1);
          return;
        }
        const h = { 'Content-Type': up.headers['content-type'] || 'application/octet-stream', 'Accept-Ranges': 'bytes' };
        if (up.headers['content-length']) h['Content-Length'] = up.headers['content-length'];
        if (up.headers['content-range']) h['Content-Range'] = up.headers['content-range'];
        res.writeHead(up.statusCode, h);
        up.pipe(res);
      },
    );
    rq.on('error', () => {
      try {
        res.destroy();
      } catch {}
    });
    rq.end();
  };
  follow(target);
}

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
    const target = u.searchParams.get('v');
    let host = '';
    try {
      host = new URL(target).hostname;
    } catch {
      return res.writeHead(403).end('bad');
    }
    if (!ALLOWED.test(host)) return res.writeHead(403).end('bad');
    proxyStream(target, req, res);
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
const pageUrl = `http://127.0.0.1:${port}/${TOKEN}/index.html`;

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-check2',
  args: ['--no-sandbox', '--hide-scrollbars'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
page.on('console', (m) => {
  if (m.type() === 'error' && !/douyinpic|byteimg|yximgs|kwimgs/.test(m.text())) {
    problems.push('console: ' + m.text().slice(0, 120));
  }
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const check = (n, ok, d) => {
  if (!ok) fail++;
  console.log(`  ${ok ? '✔' : '✘'} ${n}${d ? '  (' + d + ')' : ''}`);
};

/* ---------- 触摸事件：走 CDP，Android 上走的就是这条链路 ---------- */

const cdp = await page.createCDPSession();

async function touch(type, points) {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i })),
  });
}

async function tap(x, y) {
  await touch('touchStart', [{ x, y }]);
  await sleep(24);
  await touch('touchEnd', []);
}

async function doubleTap(x, y) {
  await tap(x, y);
  await sleep(90);
  await tap(x, y);
}

async function swipe(x, y, dx, dy, steps = 10, hold = 0) {
  await touch('touchStart', [{ x, y }]);
  for (let i = 1; i <= steps; i += 1) {
    await sleep(hold || 12);
    await touch('touchMove', [{ x: x + (dx * i) / steps, y: y + (dy * i) / steps }]);
  }
  await touch('touchEnd', []);
}

const viewerState = () =>
  page.evaluate(() => {
    const v = document.getElementById('viewer');
    const img = document.querySelectorAll('.viewer-img')[document.querySelectorAll('.viewer-img').length ? 0 : 0];
    const m = (img && img.style.transform.match(/scale\(([\d.]+)\)/)) || [];
    return {
      hidden: v.hidden,
      chromeOff: v.classList.contains('chrome-off'),
      scale: m[1] ? Number(m[1]) : 1,
      count: document.getElementById('viewerCount').textContent,
    };
  });

const imgCenter = () =>
  page.evaluate(() => {
    const img = document.querySelectorAll('.viewer-img')[0];
    const r = (img || document.getElementById('viewerStage')).getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });

await page.goto(pageUrl, { waitUntil: 'networkidle2' });
await page.evaluate(() => {
  localStorage.clear();
  document.documentElement.setAttribute('data-theme', 'dark');
});
await sleep(400);

/* ---------- 设置页 ---------- */

await page.click('#settingsBtn');
await sleep(320);
let st = await page.evaluate(() => ({
  autoPaste: document.getElementById('autoPasteBtn').getAttribute('aria-checked'),
  confirmDel: document.getElementById('confirmDelBtn').getAttribute('aria-checked'),
  history: document.getElementById('historyCount').textContent,
  groups: [...document.querySelectorAll('.group-label')].map((g) => g.textContent),
  hasHelp: !!document.getElementById('openHelpBtn'),
  licenceHidden: document.getElementById('licenceBox').hidden,
}));
check('设置页分组完整', ['外观', '使用', '数据', '关于'].every((g) => st.groups.includes(g)), st.groups.join(' / '));
check('偏好默认开启', st.autoPaste === 'true' && st.confirmDel === 'true');
check('使用说明入口存在', st.hasHelp);
check('免责声明默认收起', st.licenceHidden);
await page.screenshot({ path: path.join(OUT, 'settings.png') });

await page.click('#aboutLicenceBtn');
await sleep(260);
st = await page.evaluate(() => ({
  hidden: document.getElementById('licenceBox').hidden,
  expanded: document.getElementById('aboutLicenceBtn').getAttribute('aria-expanded'),
}));
check('点开许可与免责声明', !st.hidden && st.expanded === 'true');
await page.screenshot({ path: path.join(OUT, 'settings-licence.png') });
await page.click('#aboutLicenceBtn');
await sleep(200);

await page.evaluate(() => document.getElementById('autoPasteBtn').click());
await sleep(220);
st = await page.evaluate(() => ({
  v: document.getElementById('autoPasteBtn').getAttribute('aria-checked'),
  saved: JSON.parse(localStorage.getItem('cf.prefs.v1') || '{}').autoPaste,
}));
check('切换开关并持久化', st.v === 'false' && st.saved === false, `stored=${st.saved}`);
await page.evaluate(() => document.getElementById('autoPasteBtn').click());
await sleep(160);
await page.click('#settingsBack');
await sleep(320);

/* ---------- 解析并打开预览 ---------- */

await page.evaluate(() => {
  document.querySelector('#linkInput').value = 'https://www.douyin.com/note/7680883233307342947';
});
await page.click('#parseBtn');
await page.waitForFunction(() => document.querySelectorAll('.tile').length > 0, { timeout: 45000 });
await sleep(700);
await page.evaluate(() => document.querySelectorAll('.tile')[0].click());
await sleep(700);

let s0 = await viewerState();
check('预览已打开', !s0.hidden, `count=${s0.count}`);

/* 单击：收起界面控件，不退出 */
let c = await imgCenter();
await tap(c.x, c.y);
await sleep(420);
let s1 = await viewerState();
check('单击收起界面控件且不退出', !s1.hidden && s1.chromeOff, `visible=${!s1.hidden} chromeOff=${s1.chromeOff}`);
await page.screenshot({ path: path.join(OUT, 'tap-chrome-off.png') });

await tap(c.x, c.y);
await sleep(420);
let s2 = await viewerState();
check('再单击恢复界面控件', !s2.hidden && !s2.chromeOff);

/* 双击：放大，不退出，也不再切换界面控件 */
c = await imgCenter();
await doubleTap(c.x, c.y);
await sleep(420);
let s3 = await viewerState();
check('双击放大且不退出', !s3.hidden && s3.scale > 1.5, `scale=${s3.scale}`);
await page.screenshot({ path: path.join(OUT, 'double-tap.png') });

/* 再次双击：还原到 1，仍不退出 —— 这是之前一直挂的那条 */
await doubleTap(c.x, c.y);
await sleep(420);
let s4 = await viewerState();
check('再次双击还原且不退出', !s4.hidden && s4.scale === 1, `visible=${!s4.hidden} scale=${s4.scale}`);

/* 下滑关闭 */
c = await imgCenter();
await swipe(c.x, c.y, 0, 220, 12, 16);
await sleep(520);
let s5 = await viewerState();
check('下滑关闭预览', s5.hidden);

/* 重新打开，测左右翻页 */
await page.evaluate(() => document.querySelectorAll('.tile')[0].click());
await sleep(700);
let before = (await viewerState()).count;
c = await imgCenter();
await swipe(c.x, c.y, -160, 0, 10, 10);
await sleep(520);
let after = (await viewerState()).count;
check('左滑翻到下一张', before !== after, `${before} → ${after}`);

/* 放大的图上横向拖动只平移，不翻页 */
c = await imgCenter();
await doubleTap(c.x, c.y);
await sleep(400);
const pinned = (await viewerState()).count;
await swipe(c.x, c.y, -150, 0, 10, 10);
await sleep(460);
const still = (await viewerState()).count;
check('放大后横拖不翻页', pinned === still, `${pinned} → ${still}`);

/* 右上角关闭 */
c = await page.evaluate(() => {
  const r = document.getElementById('viewerClose').getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
});
await tap(c.x, c.y);
await sleep(460);
check('关闭按钮可退出', (await viewerState()).hidden);

/* ---------- 确认框 ---------- */

await page.evaluate(() => {
  localStorage.setItem(
    'cf.history.v1',
    JSON.stringify([{ id: '1', desc: '测试', cover: '', at: Date.now() }]),
  );
});
await page.click('#settingsBtn');
await sleep(320);
await page.click('#clearHistoryBtn');
await sleep(300);
const dlg = await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  return d ? { title: d.querySelector('.dialog-title').textContent, open: !!document.querySelector('.dialog-layer.is-open') } : null;
});
check('清空记录用页内确认框', !!dlg && dlg.open, dlg ? dlg.title : '无');
await page.screenshot({ path: path.join(OUT, 'dialog.png') });
await page.evaluate(() => [...document.querySelectorAll('.dialog-btn')].find((b) => b.textContent === '取消').click());
await sleep(280);
check(
  '取消后记录还在',
  await page.evaluate(() => (JSON.parse(localStorage.getItem('cf.history.v1') || '[]')).length === 1),
);
await page.click('#clearHistoryBtn');
await sleep(300);
await page.evaluate(() => [...document.querySelectorAll('.dialog-btn')].find((b) => b.textContent === '清空').click());
await sleep(320);
check(
  '确认后记录被清空',
  await page.evaluate(() => (JSON.parse(localStorage.getItem('cf.history.v1') || '[]')).length === 0),
);

await browser.close();
server.close();
console.log('\n  控制台问题:', problems.length ? problems : '无');
console.log(fail === 0 && problems.length === 0 ? '\n  全部通过\n' : `\n  失败 ${fail} 项\n`);
process.exit(fail === 0 && problems.length === 0 ? 0 : 1);
