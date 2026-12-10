import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { readEntries, readEntryData } from '../../scripts/zipkit.mjs';
import { parseViaNetwork } from './parse-helper.mjs';
import * as core from '../../web/core.mjs';

const require = createRequire(import.meta.url);
const APK = 'E:/deepseek/cleanframe/apk/净帧-1.0.0.apk';
const OUT = 'E:/deepseek/cleanframe/tmp/shots';
fs.mkdirSync(OUT, { recursive: true });

const buf = fs.readFileSync(APK);
const entries = new Map(readEntries(buf).map((e) => [e.name, e]));
const TOKEN = 'e2e0123456789abcdef';
const asset = (p) => {
  const e = entries.get('assets/www/' + p);
  return e ? readEntryData(buf, e) : null;
};

const ALLOWED = /(^|\.)(douyin\.com|iesdouyin\.com|snssdk\.com|douyinvod\.com|douyinpic\.com|byteimg\.com)$/i;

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
        const h = {
          'Content-Type': up.headers['content-type'] || 'video/mp4',
          'Accept-Ranges': 'bytes',
        };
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
  if (!u.pathname.startsWith('/' + TOKEN + '/')) {
    res.writeHead(403).end('{"ok":false}');
    return;
  }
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
      res.writeHead(403).end('bad');
      return;
    }
    if (!ALLOWED.test(host)) {
      res.writeHead(403).end('bad target');
      return;
    }
    proxyStream(target, req, res);
    return;
  }

  const name = rest === '' ? 'index.html' : rest;
  const data = asset(name);
  if (!data) {
    res.writeHead(404).end('not found: ' + name);
    return;
  }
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
console.log('  同源服务:', pageUrl);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-e2e',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});

const page = await browser.newPage();
const problems = [];
page.on('requestfailed', (r) => {
  const u = r.url();
  const e = (r.failure() && r.failure().errorText) || '';
  if (/douyinpic|byteimg/.test(u) || e.includes('ERR_ABORTED')) return;
  problems.push(`reqfail ${u.slice(0, 90)} ${e}`);
});
page.on('console', (m) => {
  if (m.type() === 'error' && !/douyinpic/.test(m.text())) problems.push('console: ' + m.text().slice(0, 140));
});

await page.goto(pageUrl, { waitUntil: 'networkidle2' });
await sleep(400);
await page.evaluate(() => {
  localStorage.clear();
  document.querySelector('#linkInput').value = 'https://www.douyin.com/video/7717185394551355385';
});
await page.click('#parseBtn');

// 先等卡片出来
await page.waitForFunction(() => !!document.querySelector('.card .title'), { timeout: 45000 });

// 再等视频真正可播：readyState>=1（拿到元数据）或明确报错
const state = await page
  .waitForFunction(
    () => {
      const v = document.querySelector('video.preview');
      if (!v) return { stage: 'card-no-video' };
      if (v.error) return { stage: 'video-error', code: v.error.code };
      if (v.readyState >= 1) {
        return {
          stage: 'video',
          duration: v.duration,
          w: v.videoWidth,
          h: v.videoHeight,
          readyState: v.readyState,
          src: v.currentSrc.slice(0, 110),
        };
      }
      return null;
    },
    { timeout: 45000, polling: 250 },
  )
  .then((h) => h.jsonValue())
  .catch(async () => {
    const d = await page.evaluate(() => {
      const v = document.querySelector('video.preview');
      return {
        stage: 'timeout',
        exists: !!v,
        readyState: v ? v.readyState : -1,
        networkState: v ? v.networkState : -1,
        err: v && v.error ? v.error.code : 0,
        src: v ? v.currentSrc.slice(0, 110) : '',
      };
    });
    return d;
  });

console.log('  状态:', JSON.stringify(state));

if (state.stage === 'video') {
  const seek = await page.evaluate(async () => {
    const v = document.querySelector('video.preview');
    v.currentTime = Math.min(15, (v.duration || 30) / 2);
    await new Promise((r) => setTimeout(r, 1800));
    return { t: Number(v.currentTime.toFixed(2)), readyState: v.readyState, seekable: v.seekable.length };
  });
  console.log('  跳转:', JSON.stringify(seek));
  state.seek = seek;
}

await page.screenshot({ path: path.join(OUT, 'e2e-proxy.png') });
await browser.close();
server.close();

const ok = state.stage === 'video' && state.duration > 0;
console.log('\n  ' + (ok ? '✔ 视频可播放 duration=' + state.duration + 's' : '✘ 未能播放'));
console.log('  问题:', problems.length ? problems : '无');
process.exit(ok ? 0 : 1);
